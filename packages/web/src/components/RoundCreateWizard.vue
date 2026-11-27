<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import {
  computePreviewStats,
  normalizeQueryText,
  parsePreviewRows,
  type PreviewFormat,
  type PreviewStats,
} from "../utils/importPreview";

const { t } = useI18n();
const router = useRouter();

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  /** Emitted after a round was created (and possibly started) so the
   * parent refreshes the round list. */
  created: [];
}>();

interface Round {
  id: string;
  name: string;
  status: string;
  createdAt: string;
}

interface ImportResult {
  pairs_created: number;
  queries_unmatched: number;
  unmatched_samples: string[];
  invalid_rows: number;
  invalid_samples: Record<string, string>[];
  reuse: {
    reused: number;
    invalidated: number;
    fresh: number;
  };
}

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

// Wizard steps: 0 = name, 1 = upload, 2 = preview/confirm. Once the import
// succeeds, `result` takes over step 2 and offers the start action.
//
// M6: with `sourceMode === "search"` steps 1/2 change meaning — step 1 picks
// the search source + top_n and creates the round in one shot (the POST
// starts fetching immediately), step 2 is the collecting done screen.
const step = ref(0);
const round = ref<Round | null>(null);
const phase = ref<"form" | "result">("form");
const started = ref(false);

const sourceMode = ref<"file" | "search">("file");
const sources = ref<{ id: string; name: string }[]>([]);
const sourcesLoading = ref(false);
const sourcesError = ref("");
const searchForm = reactive({ sourceId: "", topN: 20 });
const searchCreated = ref(false);

const stepTitles = computed(() =>
  sourceMode.value === "search"
    ? [
        t("page.projectDetail.roundWizard.stepName"),
        t("page.projectDetail.roundWizard.stepSource"),
        t("page.projectDetail.roundWizard.stepDone"),
      ]
    : [
        t("page.projectDetail.roundWizard.stepName"),
        t("page.projectDetail.roundWizard.stepUpload"),
        t("page.projectDetail.roundWizard.stepPreview"),
      ],
);

const nameFormRef = ref<FormInstance>();
const nameForm = reactive({ name: "" });
const nameRules: FormRules = {
  name: [{ required: true, message: t("page.projectDetail.roundWizard.nameRequired"), trigger: "blur" }],
};

const uploadForm = reactive<{ format: PreviewFormat; content: string }>({
  format: "csv",
  content: "",
});
const fileName = ref("");
const fileInputRef = ref<HTMLInputElement>();

const submitting = ref(false);
const starting = ref(false);
const errorMessage = ref("");
const preview = ref<PreviewStats | null>(null);
const result = ref<ImportResult | null>(null);
const copiedIndex = ref<number | null>(null);

const hasContent = computed(() => uploadForm.content.trim() !== "");

/** Import hit invalidations: the round cannot start until the PM resolves
 * them on the round detail page, so the start action is replaced there. */
const hasInvalidated = computed(() => (result.value?.reuse.invalidated ?? 0) > 0);

function reset(): void {
  step.value = 0;
  round.value = null;
  phase.value = "form";
  started.value = false;
  sourceMode.value = "file";
  sources.value = [];
  sourcesLoading.value = false;
  sourcesError.value = "";
  searchForm.sourceId = "";
  searchForm.topN = 20;
  searchCreated.value = false;
  nameForm.name = "";
  uploadForm.format = "csv";
  uploadForm.content = "";
  fileName.value = "";
  submitting.value = false;
  starting.value = false;
  errorMessage.value = "";
  preview.value = null;
  result.value = null;
  copiedIndex.value = null;
  if (fileInputRef.value) {
    fileInputRef.value.value = "";
  }
}

watch(visible, (open) => {
  if (open) reset();
});

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) {
    fileName.value = "";
    return;
  }
  uploadForm.content = await file.text();
  fileName.value = file.name;
  errorMessage.value = "";
}

async function createRound(): Promise<void> {
  errorMessage.value = "";
  await nameFormRef.value?.validate();
  if (sourceMode.value === "search") {
    // Search-source rounds are created in one shot at step 1: the POST needs
    // the chosen source and the round starts collecting immediately.
    step.value = 1;
    void loadSources();
    return;
  }
  submitting.value = true;
  try {
    const res = await api<{ round: Round }>(`/api/projects/${props.projectId}/rounds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: nameForm.name.trim() }),
    });
    round.value = res.round;
    step.value = 1;
  } catch {
    errorMessage.value = t("page.projectDetail.roundWizard.createError");
  } finally {
    submitting.value = false;
  }
}

/** Lists the project's search sources for the step-1 dropdown (search mode).
 * The list is PM/admin-only like the management page it links to. */
async function loadSources(): Promise<void> {
  if (sourcesLoading.value) return;
  sourcesLoading.value = true;
  sourcesError.value = "";
  try {
    const res = await api<{ items: { id: string; name: string }[] }>(
      `/api/projects/${props.projectId}/search-sources`,
    );
    sources.value = res.items;
  } catch {
    sourcesError.value = t("page.projectDetail.roundWizard.sourceLoadError");
  } finally {
    sourcesLoading.value = false;
  }
}

/** Creates a search-source round: one POST with the source id, after which
 * the round is `collecting` and the fetch queue fills it in the background. */
async function createSearchRound(): Promise<void> {
  errorMessage.value = "";
  if (!searchForm.sourceId) {
    errorMessage.value = t("page.projectDetail.roundWizard.sourceRequired");
    return;
  }
  submitting.value = true;
  try {
    const res = await api<{ round: Round }>(`/api/projects/${props.projectId}/rounds`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: nameForm.name.trim(),
        search_source_id: searchForm.sourceId,
        top_n: searchForm.topN,
      }),
    });
    round.value = res.round;
    searchCreated.value = true;
    step.value = 2;
  } catch (err) {
    if (err instanceof ApiError && err.code === "no_queries") {
      errorMessage.value = t("page.projectDetail.roundWizard.createNoQueries");
    } else if (err instanceof ApiError && err.code === "queue_not_configured") {
      errorMessage.value = t("page.projectDetail.roundWizard.createQueueNotConfigured");
    } else if (err instanceof ApiError && err.code === "not_found") {
      errorMessage.value = t("page.projectDetail.roundWizard.createSourceNotFound");
    } else {
      errorMessage.value = t("page.projectDetail.roundWizard.createError");
    }
  } finally {
    submitting.value = false;
  }
}

/** Closes the wizard and jumps to the round detail page, where the fetch
 * progress of a collecting round is shown live. */
function goRoundDetail(): void {
  if (!round.value) return;
  const roundId = round.value.id;
  visible.value = false;
  void router.push(`/rounds/${roundId}`);
}

/** Loads every query text of the project (paginated) so the preview can
 * count how many result-file rows match the query library. */
async function loadLibraryTexts(): Promise<Set<string>> {
  const texts = new Set<string>();
  const limit = 500;
  let offset = 0;
  for (;;) {
    const res = await api<{ queries: { text: string }[]; total: number }>(
      `/api/projects/${props.projectId}/queries?limit=${limit}&offset=${offset}`,
    );
    for (const query of res.queries) {
      texts.add(normalizeQueryText(query.text));
    }
    offset += res.queries.length;
    if (offset >= res.total || res.queries.length === 0) {
      break;
    }
  }
  return texts;
}

async function buildPreview(): Promise<void> {
  errorMessage.value = "";
  if (!hasContent.value) {
    errorMessage.value = t("page.projectDetail.roundWizard.parseError");
    return;
  }
  submitting.value = true;
  let rows;
  try {
    rows = parsePreviewRows(uploadForm.content, uploadForm.format);
  } catch {
    submitting.value = false;
    errorMessage.value = t("page.projectDetail.roundWizard.parseError");
    return;
  }
  try {
    const libraryTexts = await loadLibraryTexts();
    preview.value = computePreviewStats(rows, libraryTexts);
    step.value = 2;
  } catch {
    errorMessage.value = t("page.projectDetail.roundWizard.loadQueriesError");
  } finally {
    submitting.value = false;
  }
}

async function confirmImport(): Promise<void> {
  if (!round.value) return;
  errorMessage.value = "";
  submitting.value = true;
  try {
    result.value = await api<ImportResult>(`/api/rounds/${round.value.id}/import-results`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ format: uploadForm.format, content: uploadForm.content }),
    });
    phase.value = "result";
  } catch {
    errorMessage.value = t("page.projectDetail.roundWizard.importError");
  } finally {
    submitting.value = false;
  }
}

async function startRound(): Promise<void> {
  if (!round.value) return;
  errorMessage.value = "";
  starting.value = true;
  try {
    await api(`/api/rounds/${round.value.id}/start`, { method: "POST" });
    started.value = true;
    emit("created");
  } catch {
    errorMessage.value = t("page.projectDetail.roundWizard.startError");
  } finally {
    starting.value = false;
  }
}

function onClose(): void {
  // `created` is emitted from the dialog's `closed` hook, covering the X
  // button and any other close path; just close here.
  visible.value = false;
}

/** Closes the wizard and jumps to the round detail page, where the
 * invalidation queue can be resolved before starting the round. */
function goResolveInvalidations(): void {
  if (!round.value) return;
  const roundId = round.value.id;
  visible.value = false;
  void router.push(`/rounds/${roundId}`);
}

async function copySample(text: string, index: number): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    copiedIndex.value = index;
  } catch {
    errorMessage.value = t("page.projectDetail.roundWizard.copyFailed");
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="t('page.projectDetail.roundWizard.title')"
    width="640px"
    :close-on-click-modal="false"
    @closed="emit('created')"
  >
    <el-steps :active="step" align-center class="wizard-steps">
      <el-step v-for="title in stepTitles" :key="title" :title="title" />
    </el-steps>

    <el-alert v-if="errorMessage" type="error" :title="errorMessage" class="wizard-error" />

    <!-- Step 0: name the round -->
    <el-form
      v-if="step === 0"
      ref="nameFormRef"
      :model="nameForm"
      :rules="nameRules"
      label-position="top"
      @submit.prevent="createRound"
    >
      <el-form-item :label="t('page.projectDetail.roundWizard.sourceModeLabel')">
        <el-radio-group v-model="sourceMode">
          <el-radio-button value="file">
            {{ t("page.projectDetail.roundWizard.sourceModeFile") }}
          </el-radio-button>
          <el-radio-button value="search">
            {{ t("page.projectDetail.roundWizard.sourceModeSearch") }}
          </el-radio-button>
        </el-radio-group>
      </el-form-item>
      <el-form-item :label="t('page.projectDetail.roundWizard.nameLabel')" prop="name">
        <el-input
          v-model="nameForm.name"
          :placeholder="t('page.projectDetail.roundWizard.namePlaceholder')"
          maxlength="200"
        />
      </el-form-item>
    </el-form>

    <!-- Step 1: upload / paste the results file (file mode) -->
    <template v-else-if="step === 1 && sourceMode === 'file'">
      <el-form label-position="top">
        <el-form-item :label="t('page.projectDetail.roundWizard.formatLabel')">
          <el-radio-group v-model="uploadForm.format">
            <el-radio-button value="csv">CSV</el-radio-button>
            <el-radio-button value="jsonl">JSONL</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item :label="t('page.projectDetail.roundWizard.fileLabel')">
          <div class="file-row">
            <el-button @click="fileInputRef?.click()">
              {{ t("page.projectDetail.roundWizard.fileButton") }}
            </el-button>
            <span class="file-name">
              {{ fileName || t("page.projectDetail.roundWizard.noFile") }}
            </span>
            <input
              ref="fileInputRef"
              type="file"
              accept=".csv,.jsonl,.txt"
              class="file-input"
              @change="onFileChange"
            />
          </div>
        </el-form-item>
        <el-form-item :label="t('page.projectDetail.roundWizard.contentLabel')">
          <el-input
            v-model="uploadForm.content"
            type="textarea"
            :rows="8"
            :placeholder="t('page.projectDetail.roundWizard.contentPlaceholder')"
          />
        </el-form-item>
      </el-form>
    </template>

    <!-- Step 1 (search mode): pick the search source + top_n. The round is
         created by the footer's create button and starts collecting right
         away. -->
    <template v-else-if="step === 1 && sourceMode === 'search'">
      <el-alert
        v-if="sourcesError"
        type="error"
        :title="sourcesError"
        class="wizard-error"
      />
      <el-alert
        v-else-if="!sourcesLoading && sources.length === 0"
        type="warning"
        class="wizard-error"
        :closable="false"
        show-icon
      >
        <template #title>
          {{ t("page.projectDetail.roundWizard.sourceEmpty") }}
          <el-button
            size="small"
            text
            type="primary"
            @click="visible = false; router.push(`/projects/${projectId}/search-sources`)"
          >
            {{ t("page.projectDetail.roundWizard.sourceManageLink") }}
          </el-button>
        </template>
      </el-alert>
      <el-form v-else label-position="top" @submit.prevent="createSearchRound">
        <el-form-item :label="t('page.projectDetail.roundWizard.sourceLabel')">
          <el-select
            v-model="searchForm.sourceId"
            :placeholder="t('page.projectDetail.roundWizard.sourcePlaceholder')"
            :loading="sourcesLoading"
            class="source-select"
          >
            <el-option v-for="source in sources" :key="source.id" :value="source.id" :label="source.name" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('page.projectDetail.roundWizard.topNLabel')">
          <el-input-number v-model="searchForm.topN" :min="1" :max="100" />
        </el-form-item>
      </el-form>
    </template>

    <!-- Step 2: preview, then the authoritative import result -->
    <template v-else>
      <!-- Search mode: the round exists and the fetch queue is filling it. -->
      <template v-if="searchCreated">
        <el-alert
          type="success"
          :title="t('page.projectDetail.roundWizard.collectingTitle')"
          show-icon
          :closable="false"
        />
        <el-alert
          type="info"
          :title="t('page.projectDetail.roundWizard.collectingHint')"
          class="wizard-note"
          show-icon
          :closable="false"
        />
      </template>
      <template v-else-if="phase === 'form' && preview">
        <el-alert type="info" :title="t('page.projectDetail.roundWizard.previewNote')" class="wizard-note" />
        <el-descriptions :column="2" border>
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.parsedRows')">
            {{ preview.parsedRows }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.invalidRows')">
            {{ preview.invalidRows }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.matchedQueries')">
            {{ preview.matchedQueries }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.unmatchedQueries')">
            {{ preview.unmatchedQueries }}
          </el-descriptions-item>
        </el-descriptions>
        <template v-if="preview.unmatchedSamples.length > 0">
          <div class="samples-title">{{ t("page.projectDetail.roundWizard.unmatchedSamples") }}</div>
          <div v-for="(sample, index) in preview.unmatchedSamples" :key="index" class="sample-row">
            <code class="sample-text">{{ sample }}</code>
            <el-button size="small" text type="primary" @click="copySample(sample, index)">
              {{ copiedIndex === index ? t("page.projectDetail.roundWizard.copied") : t("page.projectDetail.roundWizard.copy") }}
            </el-button>
          </div>
        </template>
      </template>

      <template v-else-if="phase === 'result' && result">
        <el-alert
          :type="started ? 'success' : 'success'"
          :title="started ? t('page.projectDetail.roundWizard.started') : t('page.projectDetail.roundWizard.resultTitle')"
        />
        <el-descriptions :column="2" border class="result-desc">
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.pairsCreated')">
            {{ result.pairs_created }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.queriesUnmatched')">
            {{ result.queries_unmatched }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.invalidRowsLabel')">
            {{ result.invalid_rows }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.reuseReused')">
            {{ result.reuse.reused }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.reuseInvalidated')">
            {{ result.reuse.invalidated }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.projectDetail.roundWizard.reuseFresh')">
            {{ result.reuse.fresh }}
          </el-descriptions-item>
        </el-descriptions>
        <el-alert
          v-if="hasInvalidated"
          type="warning"
          :title="t('page.projectDetail.roundWizard.invalidatedHint', { count: result.reuse.invalidated })"
          class="wizard-note result-warning"
          show-icon
          :closable="false"
        />
        <template v-if="result.unmatched_samples.length > 0">
          <div class="samples-title">{{ t("page.projectDetail.roundWizard.unmatchedSamples") }}</div>
          <div v-for="(sample, index) in result.unmatched_samples" :key="index" class="sample-row">
            <code class="sample-text">{{ sample }}</code>
            <el-button size="small" text type="primary" @click="copySample(sample, index)">
              {{ copiedIndex === index ? t("page.projectDetail.roundWizard.copied") : t("page.projectDetail.roundWizard.copy") }}
            </el-button>
          </div>
        </template>
        <template v-if="result.invalid_samples.length > 0">
          <div class="samples-title">{{ t("page.projectDetail.roundWizard.invalidSamples") }}</div>
          <div v-for="(sample, index) in result.invalid_samples" :key="index" class="sample-row">
            <code class="sample-text">{{ JSON.stringify(sample) }}</code>
            <el-button size="small" text type="primary" @click="copySample(JSON.stringify(sample), 1000 + index)">
              {{ copiedIndex === 1000 + index ? t("page.projectDetail.roundWizard.copied") : t("page.projectDetail.roundWizard.copy") }}
            </el-button>
          </div>
        </template>
      </template>
    </template>

    <template #footer>
      <!-- Step 0 -->
      <template v-if="step === 0">
        <el-button @click="visible = false">{{ t("page.projectDetail.roundWizard.cancel") }}</el-button>
        <el-button
          type="primary"
          native-type="submit"
          :loading="submitting"
          :disabled="submitting"
          @click="createRound"
        >
          {{ t("page.projectDetail.roundWizard.next") }}
        </el-button>
      </template>
      <!-- Step 1: file upload -->
      <template v-else-if="step === 1 && sourceMode === 'file'">
        <el-button :disabled="submitting" @click="step = 0">
          {{ t("page.projectDetail.roundWizard.back") }}
        </el-button>
        <el-button type="primary" :loading="submitting" :disabled="submitting" @click="buildPreview">
          {{ t("page.projectDetail.roundWizard.next") }}
        </el-button>
      </template>
      <!-- Step 1: search source -->
      <template v-else-if="step === 1 && sourceMode === 'search'">
        <el-button :disabled="submitting" @click="step = 0">
          {{ t("page.projectDetail.roundWizard.back") }}
        </el-button>
        <el-button
          type="primary"
          :loading="submitting"
          :disabled="submitting || sources.length === 0"
          @click="createSearchRound"
        >
          {{ submitting ? t("page.projectDetail.roundWizard.creating") : t("page.projectDetail.roundWizard.createRound") }}
        </el-button>
      </template>
      <!-- Step 2 (search mode): collecting done screen -->
      <template v-else-if="searchCreated">
        <el-button type="primary" @click="goRoundDetail">
          {{ t("page.projectDetail.roundWizard.goRoundDetail") }}
        </el-button>
        <el-button @click="onClose">{{ t("page.projectDetail.roundWizard.done") }}</el-button>
      </template>
      <!-- Step 2: preview -->
      <template v-else-if="phase === 'form'">
        <el-button :disabled="submitting" @click="step = 1">
          {{ t("page.projectDetail.roundWizard.back") }}
        </el-button>
        <el-button type="primary" :loading="submitting" :disabled="submitting" @click="confirmImport">
          {{ submitting ? t("page.projectDetail.roundWizard.submitting") : t("page.projectDetail.roundWizard.submit") }}
        </el-button>
      </template>
      <!-- Step 2: result -->
      <template v-else>
        <template v-if="!started">
          <el-button v-if="hasInvalidated" type="primary" @click="goResolveInvalidations">
            {{ t("page.projectDetail.roundWizard.goResolve") }}
          </el-button>
          <el-button v-else type="primary" :loading="starting" :disabled="starting" @click="startRound">
            {{ starting ? t("page.projectDetail.roundWizard.starting") : t("page.projectDetail.roundWizard.start") }}
          </el-button>
        </template>
        <el-button v-else type="primary" @click="onClose">{{ t("page.projectDetail.queryImport.done") }}</el-button>
      </template>
    </template>
  </el-dialog>
</template>

<style scoped>
.wizard-steps {
  margin-bottom: 24px;
}
.wizard-error {
  margin-bottom: 16px;
}
.wizard-note {
  margin-bottom: 16px;
}
.result-desc {
  margin-top: 16px;
}
.result-warning {
  margin-top: 16px;
  margin-bottom: 0;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.file-name {
  font-size: 12px;
  color: #909399;
  word-break: break-all;
}
.file-input {
  display: none;
}
.source-select {
  width: 100%;
}
.samples-title {
  margin: 16px 0 8px;
  font-size: 13px;
  font-weight: 500;
}
.sample-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
}
.sample-text {
  flex: 1;
  min-width: 0;
  padding: 2px 6px;
  font-size: 12px;
  background: #f5f7fa;
  border-radius: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

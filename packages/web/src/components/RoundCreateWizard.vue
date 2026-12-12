<script setup lang="ts">
import type { FormInstance, FormRules } from "../ui";
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import { useIsPhone } from "../composables/useMediaQuery";
import {
  computePreviewStats,
  normalizeQueryText,
  parsePreviewRows,
  type PreviewFormat,
  type PreviewStats,
} from "../utils/importPreview";
import { estimatedPairs, needsSizeWarning } from "../utils/querySetWizard";
import {
  JUDGING_MODES,
  defaultJudgingMode,
  estimateHumanJudgments,
  modeMeta,
  type JudgingMode,
} from "../utils/judgingModes";
import { AppDialog, ModeCard } from "../ui";

const { t } = useI18n();
const router = useRouter();
const isPhone = useIsPhone();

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

// Wizard steps: 0 = name, 1 = data source (upload / search source),
// 2 = judging mode, 3 = preview/confirm. The round is created by the POST
// when leaving step 2 (the judging mode rides along in the create body).
// Once the import succeeds, `result` takes over step 3 and offers the start
// action.
//
// M6: with `sourceMode === "search"` step 1 picks the search source + top_n
// and step 3 is the collecting done screen (the create POST starts fetching
// immediately).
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

// Task 10: optional query set the round draws from instead of the full
// library (search mode only; file-import rounds ignore query sets).
// `""` = 全库 (no query_set_id in the create body). Sets load lazily
// alongside the source list when the wizard reaches the source step.
interface QuerySetOption {
  id: string;
  name: string;
  member_count: number;
}
const querySets = ref<QuerySetOption[]>([]);
const querySetsLoading = ref(false);
const querySetsError = ref("");
const querySetId = ref("");

const selectedQuerySet = computed(
  () => querySets.value.find((set) => set.id === querySetId.value) ?? null,
);
/** Soft warning (never blocking): the chosen set × top_n would produce an
 *  oversized judging workload. Reactive to the top_n input; a cleared
 *  top_n input (undefined) falls back to the server-side default of 20. */
const querySetSizeWarning = computed(() => {
  const set = selectedQuerySet.value;
  if (!set || !needsSizeWarning(set.member_count)) return "";
  const topN = Number.isFinite(searchForm.topN) ? searchForm.topN : 20;
  return t("page.projectDetail.roundWizard.querySetSizeWarning", {
    count: estimatedPairs(set.member_count, topN),
  });
});

// M7: judging mode picked at step 2 and sent as `judging` in the create
// body. configA is the human_llm config / llm_panel's first judge, configB
// the panel's second. M9 adds llm_cascade: configA is the cheap primary
// (full volume), configB the strong secondary (on demand).
interface LlmConfigOption {
  id: string;
  name: string;
  model: string;
  prompt_version: number;
  enabled: boolean;
}
interface CalibrationRunOption {
  id: string;
  llm_config_id: string;
  status: string;
  model: string;
  prompt_version: number;
  confidence_gate: number | null;
  created_at: string;
}
const judgingForm = reactive<{ mode: JudgingMode; configA: string; configB: string }>({
  mode: "human",
  configA: "",
  configB: "",
});
/** True once the user explicitly picks a capability card; until then the
 *  async LLM-config load applies the AI-first default. */
const judgingModeTouched = ref(false);
/** Cascade routing knobs. Percent fields are kept in percent in the form and
 *  converted to the API's [0,1] ratios when the create body is built. */
const cascadeForm = reactive({
  confidenceThreshold: 0.8,
  auditPercent: 10,
  newCategoryPercent: 100,
  sliceCategories: [] as string[],
});
const llmConfigs = ref<LlmConfigOption[]>([]);
const llmLoading = ref(false);
const llmLoadError = ref(false);
/** Calibration runs keyed by config + model + prompt version: the backend
 *  confidence gate only trusts a run that matches the config's CURRENT model
 *  and prompt version, so a stale run must not count as valid calibration. */
const calibrationRuns = ref<CalibrationRunOption[]>([]);
/** Config ids with at least one completed calibration run — selections
 *  outside this set get a soft warning (never a hard block). */
const calibratedIds = ref<Set<string>>(new Set());
let llmLoaded = false;

const enabledLlmConfigs = computed(() => llmConfigs.value.filter((c) => c.enabled));
/** Panel selects are mutually exclusive: each excludes the other's pick. */
const panelAOptions = computed(() =>
  enabledLlmConfigs.value.filter((c) => c.id !== judgingForm.configB),
);
const panelBOptions = computed(() =>
  enabledLlmConfigs.value.filter((c) => c.id !== judgingForm.configA),
);
const selectedLlmIds = computed(() => {
  if (judgingForm.mode === "human_llm") return judgingForm.configA ? [judgingForm.configA] : [];
  if (judgingForm.mode === "llm_panel" || judgingForm.mode === "llm_cascade") {
    return [judgingForm.configA, judgingForm.configB].filter((id) => id !== "");
  }
  return [];
});
const hasUncalibratedSelection = computed(() =>
  selectedLlmIds.value.some((id) => !calibratedIds.value.has(id)),
);
/** Cascade hard gate: only the LATEST done run for the primary's current
 * model + prompt version can unlock confidence routing, and its stored gate
 * must have passed. Null/zero and stale passes all fail closed, mirroring the
 * server. Soft warning only — creation is never blocked. */
const primaryHasValidCalibration = computed(() => {
  const config = llmConfigs.value.find((c) => c.id === judgingForm.configA);
  if (!config) return false;
  let latest: CalibrationRunOption | undefined;
  for (const run of calibrationRuns.value) {
    if (
      run.status !== "done" ||
      run.llm_config_id !== config.id ||
      run.model !== config.model ||
      run.prompt_version !== config.prompt_version
    ) {
      continue;
    }
    if (!latest) {
      latest = run;
      continue;
    }
    const runTime = Date.parse(run.created_at);
    const latestTime = Date.parse(latest.created_at);
    if (runTime > latestTime || (runTime === latestTime && run.id > latest.id)) {
      latest = run;
    }
  }
  return latest?.confidence_gate === 1;
});
const primaryUncalibrated = computed(
  () =>
    judgingForm.mode === "llm_cascade" &&
    judgingForm.configA !== "" &&
    !primaryHasValidCalibration.value,
);

const stepTitles = computed(() =>
  sourceMode.value === "search"
    ? [
        t("page.projectDetail.roundWizard.stepName"),
        t("page.projectDetail.roundWizard.stepSource"),
        t("page.projectDetail.roundWizard.judging.step"),
        t("page.projectDetail.roundWizard.stepDone"),
      ]
    : [
        t("page.projectDetail.roundWizard.stepName"),
        t("page.projectDetail.roundWizard.stepUpload"),
        t("page.projectDetail.roundWizard.judging.step"),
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

/** Cascade needs a primary + a secondary AI reviewer. */
const cascadeDisabled = computed(() => enabledLlmConfigs.value.length < 2);

/** Pair count shown by the mode cards' human-load estimate. Null means it
 *  cannot be known before creation (no query set picked / unparseable file),
 *  in which case the card says 「创建后计算」 instead of guessing. */
const estimatedPairCount = computed<number | null>(() => {
  if (sourceMode.value === "search") {
    const set = selectedQuerySet.value;
    if (!set) return null;
    const topN = Number.isFinite(searchForm.topN) ? searchForm.topN : 20;
    return set.member_count * topN;
  }
  if (!hasContent.value) return null;
  try {
    const rows = parsePreviewRows(uploadForm.content, uploadForm.format);
    const stats = computePreviewStats(rows, new Set<string>());
    return stats.parsedRows - stats.invalidRows;
  } catch {
    return null;
  }
});

const MODE_COST_KEYS: Record<JudgingMode, string> = {
  llm_cascade: "page.projectDetail.roundWizard.judging.modeCascadeCost",
  llm_panel: "page.projectDetail.roundWizard.judging.modePanelCost",
  human_llm: "page.projectDetail.roundWizard.judging.modeHumanLlmCost",
  human: "page.projectDetail.roundWizard.judging.modeHumanCost",
};

function modeCalibrationText(mode: JudgingMode): string {
  if (mode === "llm_cascade") {
    if (cascadeDisabled.value) {
      return t("page.projectDetail.roundWizard.judging.cascadeNeedsTwoConfigs");
    }
    if (primaryUncalibrated.value) {
      return t("page.projectDetail.roundWizard.judging.cascadePrimaryUncalibrated");
    }
    return t("page.projectDetail.roundWizard.judging.modeCascadeCalibration");
  }
  if (mode === "llm_panel") {
    return t("page.projectDetail.roundWizard.judging.modePanelCalibration");
  }
  if (mode === "human_llm") {
    return t("page.projectDetail.roundWizard.judging.modeHumanLlmCalibration");
  }
  return t("page.projectDetail.roundWizard.judging.modeHumanCalibration");
}

function modeHumanJudgmentText(mode: JudgingMode): string {
  // AI-only modes never produce per-pair human judgments; the value is exact
  // even before the pair count is known.
  if (mode === "llm_cascade" || mode === "llm_panel") {
    return t("page.projectDetail.roundWizard.judging.humanJudgmentsCount", { count: 0 });
  }
  const pairCount = estimatedPairCount.value;
  if (pairCount === null) {
    return t("page.projectDetail.roundWizard.judging.humanJudgmentsUnknown");
  }
  return t("page.projectDetail.roundWizard.judging.humanJudgmentsCount", {
    count: estimateHumanJudgments(mode, pairCount),
  });
}

function modeCardMeta(mode: JudgingMode): { label: string; value: string }[] {
  const meta = modeMeta(mode);
  return [
    {
      label: t("page.projectDetail.roundWizard.judging.metaHumanLoad"),
      value: t(meta.humanLoadKey),
    },
    {
      label: t("page.projectDetail.roundWizard.judging.metaCost"),
      value: t(MODE_COST_KEYS[mode]),
    },
    {
      label: t("page.projectDetail.roundWizard.judging.metaSuitable"),
      value: t(meta.suitableKey),
    },
    {
      label: t("page.projectDetail.roundWizard.judging.metaCalibration"),
      value: modeCalibrationText(mode),
    },
    {
      label: t("page.projectDetail.roundWizard.judging.metaHumanJudgments"),
      value: modeHumanJudgmentText(mode),
    },
  ];
}

function selectJudgingMode(mode: JudgingMode): void {
  if (round.value !== null) return;
  judgingModeTouched.value = true;
  judgingForm.mode = mode;
}

// Apply the AI-first default once the enabled-config list arrives. An
// explicit user pick wins, and a created round is never re-defaulted.
watch(
  () => enabledLlmConfigs.value.length,
  (count) => {
    if (!judgingModeTouched.value && round.value === null) {
      judgingForm.mode = defaultJudgingMode(count);
    }
  },
);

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
  querySets.value = [];
  querySetsLoading.value = false;
  querySetsError.value = "";
  querySetId.value = "";
  judgingForm.mode = "human";
  judgingForm.configA = "";
  judgingForm.configB = "";
  judgingModeTouched.value = false;
  cascadeForm.confidenceThreshold = 0.8;
  cascadeForm.auditPercent = 10;
  cascadeForm.newCategoryPercent = 100;
  cascadeForm.sliceCategories = [];
  llmConfigs.value = [];
  calibrationRuns.value = [];
  llmLoading.value = false;
  llmLoadError.value = false;
  calibratedIds.value = new Set();
  llmLoaded = false;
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

/** Step 0 → 1: validates the name; the round itself is only created when
 *  leaving the judging step (its mode rides in the create body). */
async function submitName(): Promise<void> {
  errorMessage.value = "";
  await nameFormRef.value?.validate();
  if (sourceMode.value === "search") {
    void loadSources();
    void loadQuerySets();
  }
  step.value = 1;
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

/** Lists the project's query sets for the step-1 dropdown (search mode).
 * Non-blocking unlike the source list: a failure leaves 全库 as the only
 * option and round creation still works. */
async function loadQuerySets(): Promise<void> {
  if (querySetsLoading.value) return;
  querySetsLoading.value = true;
  querySetsError.value = "";
  try {
    const res = await api<{ sets: QuerySetOption[] }>(
      `/api/projects/${props.projectId}/query-sets`,
    );
    querySets.value = res.sets;
  } catch {
    querySetsError.value = t("page.projectDetail.roundWizard.querySetLoadError");
  } finally {
    querySetsLoading.value = false;
  }
}

/** Loads the enabled LLM configs and the set of configs with a completed
 *  calibration run for the judging step. Both lists are PM/admin reads,
 *  matching the round-creation role gate. */
async function loadLlmData(): Promise<void> {
  if (llmLoaded || llmLoading.value) return;
  llmLoading.value = true;
  llmLoadError.value = false;
  try {
    const [configsRes, runsRes] = await Promise.all([
      api<{ configs: LlmConfigOption[] }>(`/api/projects/${props.projectId}/llm-configs`),
      api<{ runs: CalibrationRunOption[] }>(
        `/api/projects/${props.projectId}/llm-calibrations`,
      ),
    ]);
    llmConfigs.value = configsRes.configs;
    calibrationRuns.value = runsRes.runs;
    calibratedIds.value = new Set(
      runsRes.runs.filter((run) => run.status === "done").map((run) => run.llm_config_id),
    );
    llmLoaded = true;
  } catch {
    llmLoadError.value = true;
  } finally {
    llmLoading.value = false;
  }
}

/** Step 1 (file mode) → 2: the upload content is validated here (it used to
 *  be checked when building the preview). */
function goJudgingFromUpload(): void {
  errorMessage.value = "";
  if (!hasContent.value) {
    errorMessage.value = t("page.projectDetail.roundWizard.parseError");
    return;
  }
  step.value = 2;
  void loadLlmData();
}

/** Step 1 (search mode) → 2. */
function goJudgingFromSource(): void {
  errorMessage.value = "";
  if (!searchForm.sourceId) {
    errorMessage.value = t("page.projectDetail.roundWizard.sourceRequired");
    return;
  }
  step.value = 2;
  void loadLlmData();
}

interface CascadeRoutingPayload {
  confidence_threshold: number;
  audit_ratio: number;
  new_category_ratio: number;
  slice_categories: string[];
}

function buildJudgingPayload(): {
  mode: JudgingMode;
  llm_config_ids: string[];
  routing?: CascadeRoutingPayload;
} {
  if (judgingForm.mode === "human_llm") {
    return { mode: "human_llm", llm_config_ids: [judgingForm.configA] };
  }
  if (judgingForm.mode === "llm_panel") {
    return { mode: "llm_panel", llm_config_ids: [judgingForm.configA, judgingForm.configB] };
  }
  if (judgingForm.mode === "llm_cascade") {
    return {
      mode: "llm_cascade",
      llm_config_ids: [judgingForm.configA, judgingForm.configB],
      routing: {
        confidence_threshold: cascadeForm.confidenceThreshold,
        audit_ratio: cascadeForm.auditPercent / 100,
        new_category_ratio: cascadeForm.newCategoryPercent / 100,
        slice_categories: [...cascadeForm.sliceCategories],
      },
    };
  }
  return { mode: "human", llm_config_ids: [] };
}

/** Step 2 → 3: creates the round with the chosen judging mode, then either
 *  shows the collecting done screen (search) or the import preview (file).
 *  Once the round exists the POST is skipped — going back and forth never
 *  creates a duplicate, and the judging controls are locked. */
async function proceedFromJudging(): Promise<void> {
  errorMessage.value = "";
  if (judgingForm.mode === "human_llm" && !judgingForm.configA) {
    errorMessage.value = t("page.projectDetail.roundWizard.judging.configRequired");
    return;
  }
  if (
    judgingForm.mode === "llm_panel" &&
    (!judgingForm.configA || !judgingForm.configB || judgingForm.configA === judgingForm.configB)
  ) {
    errorMessage.value = t("page.projectDetail.roundWizard.judging.configRequired");
    return;
  }
  if (
    judgingForm.mode === "llm_cascade" &&
    (!judgingForm.configA || !judgingForm.configB)
  ) {
    errorMessage.value = t("page.projectDetail.roundWizard.judging.configRequired");
    return;
  }
  if (
    judgingForm.mode === "llm_cascade" &&
    judgingForm.configA === judgingForm.configB
  ) {
    errorMessage.value = t(
      "page.projectDetail.roundWizard.judging.cascadeConfigDistinct",
    );
    return;
  }
  submitting.value = true;
  try {
    if (!round.value) {
      const body: Record<string, unknown> = {
        name: nameForm.name.trim(),
        judging: buildJudgingPayload(),
      };
      if (sourceMode.value === "search") {
        body.search_source_id = searchForm.sourceId;
        body.top_n = searchForm.topN;
        if (querySetId.value) {
          body.query_set_id = querySetId.value;
        }
      }
      const res = await api<{ round: Round }>(`/api/projects/${props.projectId}/rounds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      round.value = res.round;
    }
  } catch (err) {
    if (err instanceof ApiError && err.code === "invalid_llm_config") {
      errorMessage.value = t("page.projectDetail.roundWizard.judging.invalidConfig");
    } else if (err instanceof ApiError && err.code === "no_queries") {
      errorMessage.value = t("page.projectDetail.roundWizard.createNoQueries");
    } else if (err instanceof ApiError && err.code === "queue_not_configured") {
      errorMessage.value = t("page.projectDetail.roundWizard.createQueueNotConfigured");
    } else if (err instanceof ApiError && err.code === "not_found") {
      if (querySetId.value) {
        // The worker returns the same not_found code for a missing search
        // source and a missing query set; with a set selected the 404 can
        // mean the set was deleted after the dropdown loaded. Clear it and
        // reload the list so a retry can succeed.
        errorMessage.value = t("page.projectDetail.roundWizard.createSourceOrSetNotFound");
        querySetId.value = "";
        void loadQuerySets();
      } else {
        errorMessage.value = t("page.projectDetail.roundWizard.createSourceNotFound");
      }
    } else if (err instanceof ApiError && err.code === "demo_round_too_large") {
      // Mirrors DEMO_ROUND_QUERY_CAP in packages/worker/src/demo/gate.ts;
      // the 409 body carries no cap value.
      errorMessage.value = t("page.projectDetail.roundWizard.createDemoRoundTooLarge", { cap: 2000 });
    } else {
      errorMessage.value = t("page.projectDetail.roundWizard.createError");
    }
    submitting.value = false;
    return;
  }
  if (sourceMode.value === "search") {
    searchCreated.value = true;
    step.value = 3;
    submitting.value = false;
    return;
  }
  // File mode: build the import preview; buildPreview manages `submitting`.
  await buildPreview();
}

/** Closes the wizard and jumps to the round detail page, where the fetch
 * progress of a collecting round is shown live. */
function goRoundDetail(): void {
  if (!round.value) return;
  const roundId = round.value.id;
  visible.value = false;
  void router.push(`/projects/${props.projectId}/rounds/${roundId}`);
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
    step.value = 3;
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
  void router.push(`/projects/${props.projectId}/rounds/${roundId}`);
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
  <AppDialog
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
      @submit.prevent="submitName"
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
      <el-alert
        v-if="sourceMode === 'file'"
        type="info"
        :title="t('page.projectDetail.roundWizard.querySetFileModeHint')"
        class="wizard-error"
        :closable="false"
        show-icon
      />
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
         created when leaving the judging step and starts collecting right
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
      <el-form v-else label-position="top" @submit.prevent="goJudgingFromSource">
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
        <!-- Task 10: optional query set, only for search-source rounds.
             Always visible in search mode so the binding is discoverable
             before a source is picked; file-import rounds ignore it. -->
        <el-form-item
          :label="t('page.projectDetail.roundWizard.querySetLabel')"
        >
          <div class="query-set-field">
            <el-select
              v-model="querySetId"
              :placeholder="t('page.projectDetail.roundWizard.querySetPlaceholder')"
              :loading="querySetsLoading"
              class="source-select"
            >
              <el-option value="" :label="t('page.projectDetail.roundWizard.querySetAll')" />
              <el-option
                v-for="set in querySets"
                :key="set.id"
                :value="set.id"
                :label="t('page.projectDetail.roundWizard.querySetOption', { name: set.name, count: set.member_count })"
              />
            </el-select>
            <el-alert
              v-if="querySetsError"
              type="error"
              :title="querySetsError"
              class="query-set-note"
              show-icon
              :closable="false"
            />
            <el-alert
              v-if="querySetSizeWarning"
              type="warning"
              :title="querySetSizeWarning"
              class="query-set-note"
              show-icon
              :closable="false"
            />
          </div>
        </el-form-item>
        <el-form-item :label="t('page.projectDetail.roundWizard.topNLabel')">
          <el-input-number v-model="searchForm.topN" :min="1" :max="100" />
        </el-form-item>
      </el-form>
    </template>

    <!-- Step 2: judging mode (M7). The create POST fires when leaving this
         step; once the round exists the controls lock (the mode is baked
         into the round). -->
    <template v-else-if="step === 2">
      <el-alert
        v-if="llmLoadError"
        type="error"
        :title="t('page.projectDetail.roundWizard.judging.configLoadError')"
        class="wizard-error"
      />
      <el-form label-position="top">
        <div class="mode-section">
          <div class="mode-section__label">
            {{ t("page.projectDetail.roundWizard.judging.modeLabel") }}
          </div>
          <div class="mode-grid">
            <ModeCard
              v-for="mode in JUDGING_MODES"
              :key="mode"
              :mode="mode"
              :title="t(modeMeta(mode).titleKey)"
              :description="t(modeMeta(mode).descKey)"
              :meta="modeCardMeta(mode)"
              :selected="judgingForm.mode === mode"
              :disabled="round !== null || (mode === 'llm_cascade' && cascadeDisabled)"
              :disabled-reason="
                mode === 'llm_cascade' && cascadeDisabled
                  ? t('page.projectDetail.roundWizard.judging.cascadeNeedsTwoConfigs')
                  : ''
              "
              @select="selectJudgingMode"
            />
          </div>
          <div
            v-if="cascadeDisabled && !llmLoading && !llmLoadError && round === null"
            class="mode-cta"
          >
            <el-button
              size="small"
              text
              type="primary"
              @click="visible = false; router.push(`/projects/${projectId}/llm-configs`)"
            >
              {{ t("page.projectDetail.roundWizard.judging.cascadeSetupCta") }}
            </el-button>
          </div>
        </div>

        <el-form-item
          v-if="judgingForm.mode === 'human_llm'"
          :label="t('page.projectDetail.roundWizard.judging.configLabel')"
        >
          <el-select
            v-model="judgingForm.configA"
            :placeholder="t('page.projectDetail.roundWizard.judging.configPlaceholder')"
            :loading="llmLoading"
            :disabled="round !== null"
            class="source-select"
          >
            <el-option
              v-for="config in enabledLlmConfigs"
              :key="config.id"
              :value="config.id"
              :label="`${config.name}（${config.model}）`"
            />
          </el-select>
        </el-form-item>

        <template v-if="judgingForm.mode === 'llm_panel'">
          <el-form-item :label="t('page.projectDetail.roundWizard.judging.configALabel')">
            <el-select
              v-model="judgingForm.configA"
              :placeholder="t('page.projectDetail.roundWizard.judging.configPlaceholder')"
              :loading="llmLoading"
              :disabled="round !== null"
              class="source-select"
            >
              <el-option
                v-for="config in panelAOptions"
                :key="config.id"
                :value="config.id"
                :label="`${config.name}（${config.model}）`"
              />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('page.projectDetail.roundWizard.judging.configBLabel')">
            <el-select
              v-model="judgingForm.configB"
              :placeholder="t('page.projectDetail.roundWizard.judging.configPlaceholder')"
              :loading="llmLoading"
              :disabled="round !== null"
              class="source-select"
            >
              <el-option
                v-for="config in panelBOptions"
                :key="config.id"
                :value="config.id"
                :label="`${config.name}（${config.model}）`"
              />
            </el-select>
          </el-form-item>
        </template>

        <template v-if="judgingForm.mode === 'llm_cascade'">
          <el-form-item :label="t('page.projectDetail.roundWizard.judging.cascadePrimaryLabel')">
            <el-select
              v-model="judgingForm.configA"
              :placeholder="t('page.projectDetail.roundWizard.judging.configPlaceholder')"
              :loading="llmLoading"
              :disabled="round !== null"
              class="source-select cascade-primary-select"
              popper-class="cascade-primary-popper"
            >
              <el-option
                v-for="config in enabledLlmConfigs"
                :key="config.id"
                :value="config.id"
                :label="`${config.name}（${config.model}）`"
              />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('page.projectDetail.roundWizard.judging.cascadeSecondaryLabel')">
            <el-select
              v-model="judgingForm.configB"
              :placeholder="t('page.projectDetail.roundWizard.judging.configPlaceholder')"
              :loading="llmLoading"
              :disabled="round !== null"
              class="source-select cascade-secondary-select"
              popper-class="cascade-secondary-popper"
            >
              <el-option
                v-for="config in enabledLlmConfigs"
                :key="config.id"
                :value="config.id"
                :label="`${config.name}（${config.model}）`"
              />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('page.projectDetail.roundWizard.judging.confidenceThresholdLabel')">
            <div class="cascade-control">
              <el-input-number
                v-model="cascadeForm.confidenceThreshold"
                class="cascade-confidence"
                :min="0.01"
                :max="1"
                :step="0.05"
                :precision="2"
                :disabled="round !== null"
              />
              <div class="field-hint">
                {{ t("page.projectDetail.roundWizard.judging.confidenceThresholdHint") }}
              </div>
            </div>
          </el-form-item>
          <el-form-item :label="t('page.projectDetail.roundWizard.judging.auditRatioLabel')">
            <div class="cascade-control">
              <el-input-number
                v-model="cascadeForm.auditPercent"
                class="cascade-audit"
                :min="0"
                :max="100"
                :step="5"
                :precision="0"
                :disabled="round !== null"
              />
              <div class="field-hint">
                {{ t("page.projectDetail.roundWizard.judging.auditRatioHint") }}
              </div>
            </div>
          </el-form-item>
          <el-form-item :label="t('page.projectDetail.roundWizard.judging.newCategoryRatioLabel')">
            <div class="cascade-control">
              <el-input-number
                v-model="cascadeForm.newCategoryPercent"
                class="cascade-newcat"
                :min="0"
                :max="100"
                :step="5"
                :precision="0"
                :disabled="round !== null"
              />
              <div class="field-hint">
                {{ t("page.projectDetail.roundWizard.judging.newCategoryRatioHint") }}
              </div>
            </div>
          </el-form-item>
          <el-form-item :label="t('page.projectDetail.roundWizard.judging.sliceCategoriesLabel')">
            <div class="cascade-control">
              <el-select
                v-model="cascadeForm.sliceCategories"
                multiple
                filterable
                allow-create
                default-first-option
                class="source-select"
                :placeholder="t('page.projectDetail.roundWizard.judging.sliceCategoriesPlaceholder')"
                :disabled="round !== null"
              />
              <div class="field-hint">
                {{ t("page.projectDetail.roundWizard.judging.sliceCategoriesHint") }}
              </div>
            </div>
          </el-form-item>
          <el-alert
            type="info"
            :title="t('page.projectDetail.roundWizard.judging.cascadeGuidance')"
            class="wizard-note"
            show-icon
            :closable="false"
          />
        </template>
      </el-form>

      <el-alert
        v-if="judgingForm.mode !== 'human' && !llmLoading && !llmLoadError && enabledLlmConfigs.length === 0"
        type="warning"
        class="wizard-note"
        :closable="false"
        show-icon
      >
        <template #title>
          {{ t("page.projectDetail.roundWizard.judging.noConfigs") }}
          <el-button
            size="small"
            text
            type="primary"
            @click="visible = false; router.push(`/projects/${projectId}/llm-configs`)"
          >
            {{ t("page.projectDetail.roundWizard.judging.manageLink") }}
          </el-button>
        </template>
      </el-alert>
      <el-alert
        v-if="
          (judgingForm.mode === 'human_llm' || judgingForm.mode === 'llm_panel') &&
          hasUncalibratedSelection
        "
        type="warning"
        :title="t('page.projectDetail.roundWizard.judging.uncalibratedWarning')"
        class="wizard-note"
        show-icon
        :closable="false"
      />
      <el-alert
        v-if="primaryUncalibrated"
        type="warning"
        :title="t('page.projectDetail.roundWizard.judging.cascadePrimaryUncalibrated')"
        class="wizard-note"
        show-icon
        :closable="false"
      />
      <div v-if="round !== null" class="field-hint locked-hint">
        {{ t("page.projectDetail.roundWizard.judging.lockedHint") }}
      </div>
    </template>

    <!-- Step 3: preview, then the authoritative import result -->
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
        <el-descriptions :column="isPhone ? 1 : 2" border>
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
        <el-descriptions :column="isPhone ? 1 : 2" border class="result-desc">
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
          @click="submitName"
        >
          {{ t("page.projectDetail.roundWizard.next") }}
        </el-button>
      </template>
      <!-- Step 1: file upload -->
      <template v-else-if="step === 1 && sourceMode === 'file'">
        <el-button :disabled="submitting" @click="step = 0">
          {{ t("page.projectDetail.roundWizard.back") }}
        </el-button>
        <el-button type="primary" :loading="submitting" :disabled="submitting" @click="goJudgingFromUpload">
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
          :disabled="submitting || sources.length === 0"
          @click="goJudgingFromSource"
        >
          {{ t("page.projectDetail.roundWizard.next") }}
        </el-button>
      </template>
      <!-- Step 2: judging mode — leaving this step creates the round -->
      <template v-else-if="step === 2">
        <el-button :disabled="submitting" @click="step = 1">
          {{ t("page.projectDetail.roundWizard.back") }}
        </el-button>
        <el-button type="primary" :loading="submitting" :disabled="submitting" @click="proceedFromJudging">
          {{ submitting ? t("page.projectDetail.roundWizard.creating") : t("page.projectDetail.roundWizard.createRound") }}
        </el-button>
      </template>
      <!-- Step 3 (search mode): collecting done screen -->
      <template v-else-if="searchCreated">
        <el-button type="primary" @click="goRoundDetail">
          {{ t("page.projectDetail.roundWizard.goRoundDetail") }}
        </el-button>
        <el-button @click="onClose">{{ t("page.projectDetail.roundWizard.done") }}</el-button>
      </template>
      <!-- Step 3: preview -->
      <template v-else-if="phase === 'form'">
        <el-button :disabled="submitting" @click="step = 2">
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
  </AppDialog>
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
.mode-section {
  margin-bottom: 18px;
}
.mode-section__label {
  margin-bottom: 8px;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.4;
}
.mode-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.mode-cta {
  margin-top: 6px;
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
  color: var(--text-muted);
  word-break: break-all;
}
.file-input {
  display: none;
}
.source-select {
  width: 100%;
}
.cascade-control {
  width: 100%;
}
.query-set-field {
  width: 100%;
}
.query-set-note {
  margin-top: 8px;
}
.field-hint {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.4;
}
.locked-hint {
  margin-top: 4px;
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
  background: var(--surface-raised);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: var(--radius-xs);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (max-width: 639px) {
  .mode-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .file-row,
  .sample-row {
    flex-wrap: wrap;
  }
  .wizard-steps {
    overflow-x: auto;
  }
  .wizard-steps :deep(.el-step__title) {
    font-size: 12px;
  }
  .wizard-note {
    white-space: normal;
  }
  :deep(.el-radio-group) {
    flex-wrap: wrap;
  }
}
</style>

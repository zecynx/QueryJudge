<script setup lang="ts">
import { computed } from "vue";
import { ElDialog } from "element-plus";
import { useIsPhone } from "../../composables/useMediaQuery";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    title?: string;
    width?: string;
    closeOnClickModal?: boolean;
    top?: string;
  }>(),
  {
    title: "",
    width: "560px",
    closeOnClickModal: true,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  close: [];
}>();

const isPhone = useIsPhone();

const dialogWidth = computed(() =>
  isPhone.value ? "calc(100vw - 16px)" : `min(${props.width}, calc(100vw - 32px))`,
);
const dialogTop = computed(() => (isPhone.value ? "8px" : (props.top ?? "15vh")));

function handleClose() {
  emit("update:modelValue", false);
  emit("close");
}
</script>

<template>
  <el-dialog
    v-bind="$attrs"
    class="app-dialog"
    :class="{ 'app-dialog--phone': isPhone }"
    :model-value="modelValue"
    :title="title"
    :width="dialogWidth"
    :top="dialogTop"
    :close-on-click-modal="closeOnClickModal"
    @close="handleClose"
  >
    <template #header="{ titleId, titleClass }">
      <slot name="header" :title-id="titleId" :title-class="titleClass">
        <span
          :id="titleId"
          :class="titleClass"
          class="el-dialog__title"
          role="heading"
          aria-level="2"
        >{{ title }}</span>
      </slot>
    </template>
    <slot />
    <template v-if="$slots.footer" #footer>
      <slot name="footer" />
    </template>
  </el-dialog>
</template>

<!-- el-dialog renders its panel through a Teleport root, so the panel does not
     inherit this component's scope id. These rules must stay global. -->
<style>
.app-dialog {
  --el-dialog-bg-color: var(--surface-raised);
  --el-dialog-border-radius: var(--radius-md);
  --el-dialog-padding-primary: var(--space-6);
  border: 1px solid var(--line);
}

.app-dialog--phone {
  --el-dialog-margin-top: 8px;
}

.app-dialog--phone .el-dialog__body {
  max-height: calc(100dvh - 160px);
  overflow-y: auto;
}

.app-dialog .el-dialog__header {
  margin-right: 0;
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--line);
}

.app-dialog .el-dialog__title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
}

.app-dialog .el-dialog__body {
  padding: var(--space-4) 0;
  color: var(--text-muted);
}

.app-dialog .el-dialog__footer {
  padding-top: var(--space-3);
  border-top: 1px solid var(--line);
}
</style>

import { ElMessage, ElMessageBox } from "element-plus";

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

/** Promise-based destructive confirmation that resolves false on cancel.
 *  Keeps ElMessageBox inside the UI layer so pages never import Element Plus. */
export async function confirm(options: ConfirmOptions): Promise<boolean> {
  try {
    await ElMessageBox.confirm(options.message, options.title, {
      type: "warning",
      confirmButtonText: options.confirmLabel,
      cancelButtonText: options.cancelLabel,
    });
    return true;
  } catch {
    return false;
  }
}

export const toast = {
  success(message: string) {
    ElMessage.success(message);
  },
  error(message: string) {
    ElMessage.error(message);
  },
  warning(message: string) {
    ElMessage.warning(message);
  },
  info(message: string) {
    ElMessage.info(message);
  },
};

<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

const { t } = useI18n();
const router = useRouter();
</script>

<template>
  <div class="round-detail-page">
    <el-card>
      <el-result icon="info" :title="t('page.roundDetail.placeholder')">
        <template #extra>
          <el-button @click="router.back()">{{ t("page.roundDetail.back") }}</el-button>
        </template>
      </el-result>
    </el-card>
  </div>
</template>

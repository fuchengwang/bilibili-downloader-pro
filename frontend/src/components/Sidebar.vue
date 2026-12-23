<script setup lang="ts">
import { computed } from 'vue'
import {
  Sparkles,
  Download,
  Search,
  CheckCircle2,
  Settings as SettingsIcon,
  User as UserIcon,
  LoaderCircle,
  Crown,
  Tv
} from 'lucide-vue-next'
import { bilibili } from '../../wailsjs/go/models'

const props = defineProps<{
  activeTab: string
  userInfo: bilibili.UserInfo | null
  userInfoLoading?: boolean
  userInfoError?: boolean
  userInfoRefreshing?: boolean
  activeTaskCount: number
  completedTaskCount?: number
  hasUpdate?: boolean
}>()

const emit = defineEmits<{
  (e: 'change-tab', tab: string): void
  (e: 'open-login'): void
  (e: 'retry-account'): void
}>()

const isVip = computed(() => {
  return props.userInfo?.isLogin && props.userInfo.vipStatus === 1
})

function normalizeImg(url?: string) {
  if (!url) return ''
  if (url.startsWith('//')) return 'https:' + url
  if (url.startsWith('http://')) return 'https://' + url.substring(7)
  return url
}

function handleAccountClick() {
  if (props.userInfoLoading) return
  if (props.userInfoError) emit('retry-account')
  else emit('open-login')
}
</script>

<template>
  <aside class="sidebar">
    <!-- App Logo & Brand (with top clearance for macOS traffic light buttons) -->
    <div class="brand" style="--wails-draggable: drag">
      <div class="logo-box">
        <img src="../assets/images/logo-universal.png" class="logo-img" alt="BBDown Logo" />
      </div>
      <div class="brand-text">
        <span class="brand-title">BBDown</span>
        <span class="brand-sub">PRO</span>
      </div>
    </div>

    <!-- Navigation Menu -->
    <nav class="nav-menu">
      <button
        class="nav-item"
        :class="{ active: activeTab === 'parse' }"
        @click="emit('change-tab', 'parse')"
      >
        <Sparkles class="nav-icon" :size="16" />
        <span class="nav-label">解析下载</span>
      </button>

      <button
        class="nav-item"
        :class="{ active: activeTab === 'account' }"
        @click="emit('change-tab', 'account')"
      >
        <Search class="nav-icon" :size="16" />
        <span class="nav-label">视频检索</span>
      </button>

      <button
        class="nav-item"
        :class="{ active: activeTab === 'queue' }"
        @click="emit('change-tab', 'queue')"
      >
        <Download class="nav-icon" :size="16" />
        <span class="nav-label">下载任务</span>
        <span v-if="activeTaskCount > 0" class="nav-badge">{{ activeTaskCount }}</span>
      </button>

      <button
        class="nav-item"
        :class="{ active: activeTab === 'history' }"
        @click="emit('change-tab', 'history')"
      >
        <CheckCircle2 class="nav-icon" :size="16" />
        <span class="nav-label">已完成</span>
        <span v-if="(completedTaskCount || 0) > 0" class="nav-badge completed-badge">{{ completedTaskCount }}</span>
      </button>

      <button
        class="nav-item"
        :class="{ active: activeTab === 'settings' }"
        @click="emit('change-tab', 'settings')"
      >
        <span class="settings-icon-wrap"><SettingsIcon class="nav-icon" :size="16" /><span v-if="hasUpdate" class="update-dot" title="有可用更新" aria-label="有可用更新"></span></span>
        <span class="nav-label">偏好设置</span>
      </button>
    </nav>

    <!-- Bottom User Account Card -->
    <div class="user-card" :class="{ 'is-loading': userInfoLoading }" @click="handleAccountClick">
      <div class="avatar-wrap">
        <div v-if="userInfoLoading" class="avatar-placeholder">
          <LoaderCircle :size="16" class="account-spinner" aria-label="正在加载账号" />
        </div>
        <img
          v-else-if="userInfo?.isLogin && userInfo.face"
          :src="normalizeImg(userInfo.face)"
          class="user-avatar"
          referrerpolicy="no-referrer"
          alt="Avatar"
        />
        <div v-else class="avatar-placeholder">
          <UserIcon :size="16" />
        </div>
        <div v-if="isVip" class="vip-crown" title="大会员">
          <Crown :size="9" />
        </div>
      </div>

      <div class="user-info">
        <div class="user-name">
          <template v-if="userInfoLoading">正在加载账号</template>
          <template v-else-if="userInfoError">账号暂不可用</template>
          <template v-else>{{ userInfo?.isLogin ? userInfo.uname : '点击登录账号' }}</template>
        </div>
        <div class="user-status">
          <span v-if="userInfoLoading" class="normal-text">请稍候</span>
          <span v-else-if="userInfoError" class="normal-text">点击重试</span>
          <span v-else-if="userInfo?.isLogin" :class="isVip ? 'vip-text' : 'normal-text'">
            {{ userInfo.vipLabel || '普通用户' }}
          </span>
          <span v-else class="login-hint">登录解锁 4K/1080P60</span>
        </div>
      </div>
      <span v-if="userInfoRefreshing && userInfo?.isLogin" class="account-verifying" role="status" aria-label="正在校验登录状态" title="正在校验登录状态">
        <LoaderCircle :size="12" aria-hidden="true" />
      </span>
    </div>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 200px;
  min-width: 200px;
  max-width: 200px;
  height: 100%;
  background: var(--bg-sidebar);
  border-right: 1px solid var(--border-hairline);
  display: flex;
  flex-direction: column;
  padding: var(--sidebar-top-padding) 12px 16px;
  box-sizing: border-box;
  flex-shrink: 0;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 8px 20px 8px;
  margin-bottom: 6px;
}

.logo-box {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.logo-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  filter: drop-shadow(0 4px 8px rgba(0, 0, 0, 0.3));
}

.brand-text {
  display: flex;
  align-items: center;
  gap: 6px;
}

.brand-title {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-primary);
  letter-spacing: -0.2px;
}

.brand-sub {
  font-size: 9px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(242, 93, 142, 0.12);
  color: var(--bili-pink);
  letter-spacing: 0.5px;
}

.nav-menu {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
}

.nav-item {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  background: transparent;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  font-weight: 500;
  transition: background var(--transition-fast), color var(--transition-fast), box-shadow var(--transition-fast);
  border: none;
  text-align: left;
}

.nav-item:hover {
  background: var(--neutral-05);
  color: var(--text-primary);
}

.nav-item.active {
  background: var(--nav-active-bg);
  box-shadow: var(--nav-active-shadow, var(--surface-highlight));
  color: var(--nav-active-text, var(--text-primary));
  font-weight: 600;
}

.nav-item.active .nav-icon {
  color: var(--bili-pink);
}

.settings-icon-wrap { position: relative; display: inline-flex; flex-shrink: 0; }
.update-dot { position: absolute; top: -3px; right: -3px; width: 6px; height: 6px; border-radius: 50%; background: #00aeec; box-shadow: 0 0 0 2px var(--bg-sidebar); }

.nav-icon {
  flex-shrink: 0;
  color: inherit;
}

.nav-label {
  flex: 1;
  white-space: nowrap;
}

.nav-badge {
  background: var(--nav-badge-queue-bg);
  color: var(--nav-badge-queue-text);
  min-width: 18px;
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  padding: 2px 5px;
  border-radius: var(--radius-full);
  line-height: 1.4;
  text-align: center;
}

.nav-badge.completed-badge {
  background: var(--nav-badge-completed-bg);
  color: var(--nav-badge-completed-text);
}

.user-card {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--neutral-03);
  border: 1px solid transparent;
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
}

.user-card:hover {
  background: var(--neutral-06);
  border-color: var(--border-subtle);
}

.user-card.is-loading { cursor: wait; }
.account-spinner { animation: accountSpin 0.8s linear infinite; }
.account-verifying { display: flex; align-items: center; flex-shrink: 0; margin-left: auto; color: var(--text-muted); opacity: 0.5; pointer-events: none; }
.account-verifying svg { animation: accountSpin 1.3s linear infinite; }
@keyframes accountSpin { to { transform: rotate(360deg); } }

.avatar-wrap {
  position: relative;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
}

.user-avatar {
  width: 100%;
  height: 100%;
  border-radius: var(--radius-full);
  object-fit: cover;
  border: 1px solid var(--neutral-15);
}

.avatar-placeholder {
  width: 100%;
  height: 100%;
  border-radius: var(--radius-full);
  background: var(--neutral-08);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-secondary);
}

.vip-crown {
  position: absolute;
  bottom: -2px;
  right: -2px;
  background: var(--vip-gold);
  color: #000000;
  border-radius: var(--radius-full);
  width: 13px;
  height: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.user-info {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  gap: 1px;
}

.user-name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user-status {
  font-size: 10.5px;
  line-height: 1.2;
}

.vip-text {
  color: var(--vip-gold);
  font-weight: 600;
}

.normal-text {
  color: var(--text-muted);
}

.login-hint {
  color: var(--bili-pink);
}
</style>

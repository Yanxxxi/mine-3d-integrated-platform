<script setup lang="ts">
import UiIcon from './UiIcon.vue'
import type { Topic } from '../topics'

export type Workspace = 'presentation' | 'cloud' | 'topic' | 'qa' | 'exports'

defineProps<{
  active: Workspace
  topics: Topic[]
  current: string
  collapsed: boolean
}>()
defineEmits<{
  open: [workspace: Workspace, topicId?: string]
  toggle: []
}>()
</script>

<template>
  <nav class="modules" :class="{ collapsed }" aria-label="功能导航">
    <div class="list scroll-slim">
      <div class="heading"><span>场景浏览</span></div>
      <button aria-label="三维展示" title="三维展示 · 全景浏览" :aria-pressed="active === 'presentation'"
        @click="$emit('open', 'presentation')">
        <UiIcon name="fit" :size="18" /><span>三维展示</span>
      </button>
      <div class="heading sub">
        <span>工程分析</span>
        <button class="toggle" :aria-label="collapsed ? '展开导航' : '收起导航'" :aria-expanded="!collapsed"
          :title="collapsed ? '展开导航' : '收起导航'" @click="$emit('toggle')">
          <UiIcon name="chevron" :size="15" />
        </button>
      </div>
      <button aria-label="点云工程" title="点云工程" :aria-pressed="active === 'cloud'"
        @click="$emit('open', 'cloud')">
        <UiIcon name="cube" :size="18" /><span>点云工程</span>
      </button>
      <button v-for="topic in topics" :key="topic.id" :aria-label="topic.name"
        :title="topic.name + ' · ' + topic.owner" :aria-pressed="active === 'topic' && current === topic.id"
        @click="$emit('open', 'topic', topic.id)">
        <UiIcon v-if="!collapsed" name="map" :size="18" />
        <b v-else>{{ Array.from(topic.name).slice(0, 2).join('') }}</b>
        <span>{{ topic.name }}</span>
      </button>
    </div>
    <div class="services">
      <div class="heading"><span>公共服务</span></div>
      <button aria-label="智能问答" title="智能问答" :aria-pressed="active === 'qa'" @click="$emit('open', 'qa')">
        <UiIcon name="send" :size="17" /><span>智能问答</span>
      </button>
      <button aria-label="制图与报告" title="制图与报告" :aria-pressed="active === 'exports'" @click="$emit('open', 'exports')">
        <UiIcon name="briefing" :size="18" /><span>制图与报告</span>
      </button>
    </div>
  </nav>
</template>

<style scoped>
.modules {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--surface);
  border-right: 1px solid var(--line);
  padding: 14px 9px;
}
.heading, button { display: flex; align-items: center; }
.heading {
  justify-content: space-between;
  padding: 0 6px 8px 10px;
  color: var(--text-3);
  font-size: var(--font-xs);
}
.heading.sub { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--line); }
button {
  width: 100%;
  min-height: 41px;
  gap: 9px;
  margin-bottom: 3px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  color: var(--text-2);
  text-align: left;
}
button:hover { background: var(--surface-soft); color: var(--text-1); }
button[aria-pressed=true] { color: var(--accent); background: var(--accent-soft); }
button span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
button svg { flex-shrink: 0; }
.toggle { width: 26px; min-height: 26px; margin: 0; padding: 5px; justify-content: center; }
.toggle svg { transform: rotate(90deg); }
.list { overflow-y: auto; min-height: 0; }
.services { border-top: 1px solid var(--line); margin-top: 14px; padding-top: 18px; }
.collapsed span { display: none; }
.collapsed button, .collapsed .heading { justify-content: center; padding-inline: 0; }
.collapsed .toggle svg { transform: rotate(-90deg); }
.collapsed b { font-size: var(--font-xs); font-weight: 500; }
</style>

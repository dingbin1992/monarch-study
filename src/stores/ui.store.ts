import { ref } from 'vue'
import { defineStore } from 'pinia'

/** 全局 UI 状态：当前主要用于 Android 窄屏导航抽屉 */
export const useUiStore = defineStore('ui', () => {
  const mobileNavOpen = ref(false)

  function openNav(): void {
    mobileNavOpen.value = true
  }

  function closeNav(): void {
    mobileNavOpen.value = false
  }

  function toggleNav(): void {
    mobileNavOpen.value = !mobileNavOpen.value
  }

  return { mobileNavOpen, openNav, closeNav, toggleNav }
})

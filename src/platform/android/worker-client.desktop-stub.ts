/**
 * Electron 构建占位：桌面端不会安装/调用 Android StudyAPI，
 * 用它替代真实 Worker 客户端，避免把 Android 数据 Worker 及其依赖打进渲染层。
 */
export class AndroidWorkerClient {
  invoke(): Promise<never> {
    return Promise.reject(new Error('Android 数据 Worker 仅在移动端可用'))
  }

  flush(): Promise<never> {
    return Promise.reject(new Error('Android 数据 Worker 仅在移动端可用'))
  }

  dispose(): void {
    // desktop stub
  }
}

/**
 * Android 文件导出：写入应用缓存目录后调起系统分享面板，用户可保存到文件或分享。
 * 不使用浏览器 Blob + <a download>（Capacitor WebView 行为不一致）。
 */
export async function shareTextFileAndroid(fileName: string, content: string): Promise<void> {
  const [{ Filesystem, Directory, Encoding }, { Share }] = await Promise.all([
    import('@capacitor/filesystem'),
    import('@capacitor/share')
  ])
  const result = await Filesystem.writeFile({
    path: fileName,
    data: content,
    directory: Directory.Cache,
    encoding: Encoding.UTF8
  })
  await Share.share({
    title: fileName,
    url: result.uri,
    dialogTitle: '导出文件'
  })
}

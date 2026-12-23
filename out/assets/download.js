(function () {
  'use strict';
  const status = document.getElementById('download-status');
  const retry = document.getElementById('download-retry');
  const open = document.getElementById('download-open');
  async function download() {
    retry.hidden = true;
    open.hidden = true;
    open.removeAttribute('href');
    status.textContent = '正在获取下载链接…';
    try {
      const params = new URLSearchParams(window.location.search);
      const profileId = params.get('profile');
      const key = params.get('key');
      if (!['dengjie', 'wangboning'].includes(profileId) || !key) throw new Error('下载链接不完整。');
      // Old bookmarks use a profile and object key. Resolve only published files.
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
      const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
      const response = await fetch('/out/download/links.json', { credentials:'omit', redirect:'error', cache:'no-cache' });
      if (!response.ok) throw new Error('暂时无法获取文件，请稍后重试。');
      const file = (await response.json())[profileId]?.[hash];
      if (!file || !file.path.startsWith('/out/' + profileId + '/files/' + hash.slice(0,24) + '.') ||
          !/^\/out\/[a-z]+\/files\/[a-f0-9]{24}\.[a-z0-9]+$/.test(file.path)) throw new Error('文件尚未发布或已被移除。');
      open.href = file.path;
      status.textContent = `正在下载：${file.name}`;
      const anchor = document.createElement('a');
      anchor.href = file.path;
      anchor.download = String(file.name || 'download').replace(/[\\/]/g, '-');
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      status.textContent = `已开始下载：${file.name}。若未弹出下载，可点击“重新下载”。`;
    } catch (error) {
      status.textContent = error.message || '下载失败，请重试。';
      open.hidden = !open.hasAttribute('href');
    } finally {
      retry.hidden = false;
    }
  }
  retry.addEventListener('click', download);
  download();
})();

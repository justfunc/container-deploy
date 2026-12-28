#!/usr/bin/env node
const { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { pipeline } = require('node:stream/promises');
const { execFileSync } = require('node:child_process');

// ================= 1. 防崩溃全局保护 =================
process.on('uncaughtException', (err) => {
  console.error('[WARN] 捕获到未处理异常 (进程已保活):', err.message || err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[WARN] 捕获到未处理 Promise 拒绝 (进程已保活):', reason);
});

// ================= 2. 配置区 =================
const BASE_DIR = __dirname;
const FRONTEND_DIR = join(BASE_DIR, 'dist');
const DATA_DIR = join(BASE_DIR, 'data');
const BUNDLE_FILE = join(BASE_DIR, 'sub-store.bundle.js');
const LOCAL_MANIFEST_FILE = join(BASE_DIR, 'runtime-manifest.json');

const MANIFEST_URL = 'https://github.com/sub-store-org/Sub-Store-Front-End/releases/latest/download/runtime-manifest.json';
const BUNDLE_URL = 'https://github.com/sub-store-org/Sub-Store/releases/latest/download/sub-store.bundle.js';
const FRONTEND_URL = 'https://github.com/sub-store-org/Sub-Store-Front-End/releases/latest/download/dist.zip';

// 自动适配 KataBump 分配的端口
const PORT = Number(process.env.SERVER_PORT || process.env.PORT) || 20116;
const API_PATH = process.env.API_PATH || '/eb0a12561c46d98412b6e62926cea3d2';
const CORS_ALLOWED_ORIGINS = process.env.CORS_ALLOWED_ORIGINS || '*';

const CUSTOM_ENV = {
  SUB_STORE_BACKEND_MERGE: 'true',
  SUB_STORE_FRONTEND_PATH: FRONTEND_DIR,
  SUB_STORE_CORS_ALLOWED_ORIGINS: CORS_ALLOWED_ORIGINS,
  SUB_STORE_FRONTEND_BACKEND_PATH: API_PATH,
  SUB_STORE_DATA_BASE_PATH: DATA_DIR,
  SUB_STORE_BACKEND_API_PORT: String(PORT),
};
// ===============================================

async function downloadFile(url, dest) {
  console.log(`[INFO] 正在下载: ${url}`);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Node-SubStore-Launcher' },
  });
  if (!res.ok) {
    throw new Error(`下载失败 (${res.status} ${res.statusText}): ${url}`);
  }
  await pipeline(res.body, createWriteStream(dest));
  console.log(`[INFO] 下载完成: ${dest}`);
}

function extractZip(zipPath, targetDir) {
  try {
    execFileSync('unzip', ['-oq', zipPath, '-d', targetDir]);
  } catch {
    execFileSync('tar', ['-xf', zipPath, '-C', targetDir]);
  }
}

/**
 * 检查远端 runtime-manifest.json 是否与本地一致
 * 返回 { needUpdate: boolean, remoteText: string | null }
 */
async function checkManifestUpdate() {
  // 若本地缺少核心文件，直接判定需要更新
  if (!existsSync(BUNDLE_FILE) || !existsSync(join(FRONTEND_DIR, 'index.html'))) {
    console.log('[INFO] 检测到本地文件缺失，准备下载...');
    return { needUpdate: true, remoteText: null };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000); // 8秒超时防止卡死启动

    const res = await fetch(MANIFEST_URL, {
      headers: { 'User-Agent': 'Node-SubStore-Launcher' },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      console.warn(`[WARN] 检查更新失败 (HTTP ${res.status})，跳过更新并直接使用本地缓存。`);
      return { needUpdate: false, remoteText: null };
    }

    const remoteText = (await res.text()).trim();
    const localText = existsSync(LOCAL_MANIFEST_FILE)
      ? readFileSync(LOCAL_MANIFEST_FILE, 'utf-8').trim()
      : '';

    if (remoteText !== localText) {
      let versionHint = '';
      try {
        const parsed = JSON.parse(remoteText);
        if (parsed.version) versionHint = ` (v${parsed.version})`;
      } catch {}
      console.log(`[INFO] 发现 Sub-Store 新版本${versionHint}，准备更新...`);
      return { needUpdate: true, remoteText };
    }

    console.log('[INFO] 当前已是最新版本，直接启动。');
    return { needUpdate: false, remoteText: null };
  } catch (err) {
    console.warn(`[WARN] 检查更新网络超时或异常 (${err.message})，跳过更新并直接使用本地缓存。`);
    return { needUpdate: false, remoteText: null };
  }
}

async function prepareFiles() {
  mkdirSync(DATA_DIR, { recursive: true });

  const forceUpdate = process.env.AUTO_UPDATE === 'true';
  let needUpdate = forceUpdate;
  let remoteManifestText = null;

  if (!forceUpdate) {
    const checkResult = await checkManifestUpdate();
    needUpdate = checkResult.needUpdate;
    remoteManifestText = checkResult.remoteText;
  } else {
    console.log('[INFO] 检测到 AUTO_UPDATE=true，强制重新下载最新文件...');
  }

  if (needUpdate) {
    // 1. 下载最新后端 bundle
    await downloadFile(BUNDLE_URL, BUNDLE_FILE);

    // 2. 下载并覆盖前端 dist
    const zipPath = join(BASE_DIR, 'dist.zip');
    try {
      await downloadFile(FRONTEND_URL, zipPath);
      rmSync(FRONTEND_DIR, { recursive: true, force: true });
      extractZip(zipPath, BASE_DIR);
      mkdirSync(FRONTEND_DIR, { recursive: true });
    } finally {
      if (existsSync(zipPath)) {
        rmSync(zipPath, { force: true });
      }
    }

    // 3. 全部下载解压成功后，保存最新的 manifest 记录
    if (!remoteManifestText) {
      try {
        const res = await fetch(MANIFEST_URL);
        if (res.ok) remoteManifestText = (await res.text()).trim();
      } catch {}
    }
    if (remoteManifestText) {
      writeFileSync(LOCAL_MANIFEST_FILE, remoteManifestText, 'utf-8');
    }
  }
}

async function main() {
  await prepareFiles();

  Object.assign(process.env, CUSTOM_ENV);
  process.chdir(DATA_DIR);

  require(BUNDLE_FILE);
}

main().catch((err) => {
  console.error('[ERROR] 启动失败:', err);
  process.exit(1);
});

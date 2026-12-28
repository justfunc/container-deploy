#!/usr/bin/env node
const { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { pipeline } = require('node:stream/promises');
const { execFileSync } = require('node:child_process');
const { inflateRawSync } = require('node:zlib');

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
    headers: { 'User-Agent': 'curl/8.7.1' },
  });
  if (!res.ok) {
    throw new Error(`下载失败 (${res.status} ${res.statusText}): ${url}`);
  }
  await pipeline(res.body, createWriteStream(dest));
  console.log(`[INFO] 下载完成: ${dest}`);
}

/**
 * 纯 Node.js 原生解压 ZIP（不依赖系统 unzip / tar 命令）
 */
function extractZip(zipPath, targetDir) {
  const buf = readFileSync(zipPath);
  const resolvedTarget = resolve(targetDir);

  // 从文件末尾向前定位 End of Central Directory (EOCD: 0x06054b50)
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('无效的 ZIP 文件：未找到中央目录结束标记');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  let cdOffset = buf.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error('无效的 ZIP 中央目录条目');
    }

    const compressionMethod = buf.readUInt16LE(cdOffset + 10);
    const compressedSize = buf.readUInt32LE(cdOffset + 20);
    const fileNameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);

    const fileName = buf.toString('utf8', cdOffset + 46, cdOffset + 46 + fileNameLen);
    cdOffset += 46 + fileNameLen + extraLen + commentLen;

    // 防止路径穿越攻击
    const outPath = resolve(resolvedTarget, fileName);
    if (!outPath.startsWith(resolvedTarget + sep) && outPath !== resolvedTarget) {
      continue;
    }

    if (fileName.endsWith('/')) {
      mkdirSync(outPath, { recursive: true });
      continue;
    }

    // 读取本地文件头定位数据起始偏移
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const compressedData = buf.subarray(dataStart, dataStart + compressedSize);

    mkdirSync(dirname(outPath), { recursive: true });

    if (compressionMethod === 0) {
      writeFileSync(outPath, compressedData);
    } else if (compressionMethod === 8) {
      writeFileSync(outPath, inflateRawSync(compressedData));
    } else {
      throw new Error(`不支持的 ZIP 压缩算法: ${compressionMethod}`);
    }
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

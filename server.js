import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync, spawn } from 'node:child_process';

const BIN_PATH = path.resolve('./sb/sing-box');
const CONFIG_PATH = path.resolve('./config.json');
const PORT = Number(process.env.SERVER_PORT || process.env.PORT) || 27281;
const UUID = 'b02ce461-ac2f-4bc2-921e-99a014cb0a40';

function writeConfig() {
  console.log(`[INFO] 准备写入配置文件:${CONFIG_PATH}`);
  if (fs.existsSync(CONFIG_PATH)){ 
    console.log(`[INFO] 检测到${CONFIG_PATH}已存在，跳过文件写入`);
    return; 
  }
  const config = {
    log: { level: 'warn' },
    inbounds: [
      {
        type: "vless",
        tag: "vless-reality-in",
        listen: "::",
        listen_port: PORT,
        users: [
          {
            uuid: UUID,
            flow: "xtls-rprx-vision"
          }
        ],
        tls: {
          enabled: true,
          server_name: "www.microsoft.com",
          reality: {
            enabled: true,
            handshake: {
              server: "www.microsoft.com",
              server_port: 443
            },
            private_key: "YPYzmoM6-VuliiHZLhjPGUwFXrQt-trzvfwcTx1G_Fk",
            short_id: [
              "9b4a56c8a6aa76ba"
            ]
          }
        }
      }
    ],
    outbounds: [{ type: 'direct', tag: 'direct' }]
  };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
  console.log('[INFO] 配置文件写入成功！');
}

/**
 * 自动识别容器 CPU 架构
 */
function getArch() {
  const arch = os.arch();
  if (arch === 'x64') return 'amd64';
  if (arch === 'arm64') return 'arm64';
  throw new Error(`不支持的 CPU 架构: ${arch}`);
}

/**
 * 检测并自动下载最新版 sing-box
 */
async function ensureSingBox() {
  if (fs.existsSync(BIN_PATH)) {
    console.log('[INFO] 检测到 sing-box 已存在，跳过下载。');
    return;
  }

  console.log('[INFO] 未找到 sing-box，正在获取最新版本号...');
  const arch = getArch();

  // 1. 请求 GitHub API 获取最新正式版 Release 信息
  const res = await fetch('https://api.github.com/repos/SagerNet/sing-box/releases/latest', {
    headers: { 
        'Accept': 'application/json'
    }
  });
  if (!res.ok) {
    throw new Error(`获取 GitHub Release 失败: HTTP ${res.status}`);
  }

  const release = await res.json();
  const version = release.name;
  console.log(`########## sing-box version: ${version}`);
  const fileName = `sing-box-${version}-linux-${arch}`;
  const tarName = `${fileName}.tar.gz`;
  const downloadUrl = `https://github.com/SagerNet/sing-box/releases/latest/download/${tarName}`;

  console.log(`[INFO] 正在下载最新版 sing-box v${version} (${arch})...`);
  const fileRes = await fetch(downloadUrl);
  if (!fileRes.ok) {
    throw new Error(`下载失败: HTTP ${fileRes.status}`);
  }

  const buffer = Buffer.from(await fileRes.arrayBuffer());
  const tarPath = path.resolve(`./${tarName}`);
  fs.writeFileSync(tarPath, buffer);

  console.log('[INFO] 正在解压 sing-box...');
  execSync(`tar -xzf "${tarPath}" -C .`);
  fs.renameSync(path.resolve(`./${fileName}`), './sb');

  fs.chmodSync(BIN_PATH, 0o755);
   fs.rmSync(tarPath, { force: true });
  console.log(`[INFO] sing-box v${version} 安装完成！`);
}

/**
 * 启动并守护 sing-box 进程
 */
function startCore() {
  console.log(`[INFO] 正在启动 sing-box (端口: ${PORT})...`);

  const child = spawn(BIN_PATH, ['run', '-c', CONFIG_PATH], {
    stdio: 'inherit'
  });

  // 输出标准就绪日志，触发 Pterodactyl/Nodaroo 面板状态变为 Running
  setTimeout(() => {
    console.log(`Server started and listening on 0.0.0.0:${PORT}`);
  }, 1500);

  child.on('exit', (code) => {
    console.error(`[WARN] sing-box 意外退出 (退出码: ${code})，3 秒后自动重启...`);
    setTimeout(startCore, 3000);
  });
}

// 主入口
(async () => {
  try {
    await ensureSingBox();
    writeConfig(); 
    startCore();
  } catch (err) {
    console.error('[ERROR] 启动失败:', err);
    process.exit(1);
  }
})();

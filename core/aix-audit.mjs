import fs from 'node:fs/promises';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { atomicJson, id, sha } from './util.mjs';

const MiB = 1024 * 1024;
const MAX_ARCHIVE = 128 * MiB;
const PAYLOAD_BUDGET = 64 * MiB;
const manifestPath = 'META-INF/aix/manifest.json';
const categories = {
  image: /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i,
  audio: /\.(?:wav|mp3|ogg|m4a|aac|flac|opus)$/i,
  video: /\.(?:mp4|webm|mov|m4v)$/i,
  font: /\.(?:ttf|otf|woff2?)$/i,
  codeData: /\.(?:[cm]?js|ts|ink|wxss|wxml|html|css|json|xml|wasm)$/i,
};

export function aixSize(bytes) {
  return {
    bytes, requiredLimitBytes:2 * MiB, recommendedTargetBytes:MiB,
    sizeStatus:bytes > 2 * MiB ? 'over_required_limit' :
      bytes > MiB ? 'within_limit_above_recommended' : 'within_recommended',
  };
}

function suspectedClutter(file) {
  const parts = file.toLowerCase().split('/');
  const name = parts.pop();
  if (/^(?:agents\.md|notice(?:\.(?:md|txt))?|license(?:\.(?:md|txt))?)$/.test(name)) return null;
  if (name.endsWith('.aix')) return 'nested-package';
  if (/\.log$|^logs?\d*\.txt$/.test(name)) return 'log';
  if (parts.some(part => /^backup|\.bak/.test(part)) || /\.backup\.|\.(?:bak|backup)$/.test(name)) return 'backup';
  if (parts.some(part => /^(?:\.(?:agents|claude|workbuddy|qoder|cache)|node_modules|_gen|docs?|previews?|screenshots?|tests?|__tests__)$/.test(part))) return 'development-content';
  return null;
}

function unsafeName(name) {
  return !name || /[\\:\0]/.test(name) || name.startsWith('/') || name.split('/').includes('..') || Object.hasOwn(Object.prototype, name);
}

export async function readAixFile(file) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 22 || stat.size > MAX_ARCHIVE) throw new Error('请选择有效的 AIX 文件（最大 128 MiB）');
    const data = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw new Error('读取期间 AIX 文件已变化');
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('读取期间 AIX 文件已变化');
    return data;
  } finally { await handle.close(); }
}

export function readAixAgentId(data) {
  const files = unzipSync(data, { filter:entry => entry.name === manifestPath && entry.originalSize <= MiB });
  const manifest = files[manifestPath];
  return manifest ? JSON.parse(Buffer.from(manifest).toString('utf8')).agent_id ?? null : null;
}

export function inventoryAix(data) {
  const entries = [], names = new Map(), bySize = new Map();
  const totals = {};
  unzipSync(data, { filter: ({ name, size, originalSize, compression }) => {
    if (name.endsWith('/')) return false;
    names.set(name, (names.get(name) || 0) + 1);
    const category = Object.keys(categories).find(key => categories[key].test(name)) || 'other';
    const total = totals[category] ??= { count:0, compressedBytes:0, uncompressedBytes:0 };
    total.count++;
    total.compressedBytes += size;
    total.uncompressedBytes += originalSize;
    const entry = { path:name, compressedBytes:size, uncompressedBytes:originalSize, compression };
    entries.push(entry);
    if (originalSize) {
      if (!bySize.has(originalSize)) bySize.set(originalSize, []);
      bySize.get(originalSize).push(entry);
    }
    return false;
  }});
  if (!entries.length) throw new Error('AIX 归档没有文件');
  entries.sort((a, b) => b.compressedBytes - a.compressedBytes);
  const compressedBytes = entries.reduce((sum, entry) => sum + entry.compressedBytes, 0);
  if (compressedBytes > data.length) throw new Error('AIX 目录的压缩字节数无效');
  const suspiciousEntries = entries.flatMap(({ path, compressedBytes }) => {
    const reason = suspectedClutter(path);
    return reason ? [{ path, compressedBytes, reason }] : [];
  });
  const selected = new Set(), duplicateCheckSkipped = [];
  let remaining = PAYLOAD_BUDGET;
  for (const group of bySize.values()) {
    if (group.length < 2) continue;
    const canRead = group.filter(entry => names.get(entry.path) === 1 && !unsafeName(entry.path) && [0, 8].includes(entry.compression));
    const groupBytes = canRead.length * group[0].uncompressedBytes;
    if (canRead.length >= 2 && groupBytes <= remaining) {
      for (const entry of canRead) selected.add(entry.path);
      remaining -= groupBytes;
    }
    for (const entry of group) if (!selected.has(entry.path)) duplicateCheckSkipped.push(entry.path);
  }
  const digests = new Map();
  let inspectionError;
  if (selected.size) {
    try {
      const files = unzipSync(data, { filter:entry => selected.has(entry.name) });
      for (const entry of entries) {
        if (!selected.has(entry.path)) continue;
        const content = files[entry.path];
        if (!content || content.length !== entry.uncompressedBytes) {
          duplicateCheckSkipped.push(entry.path);
          continue;
        }
        const digest = sha(content);
        if (!digests.has(digest)) digests.set(digest, []);
        digests.get(digest).push(entry);
      }
    } catch {
      inspectionError = '部分条目无法解压，重复内容未核对';
      for (const name of selected) duplicateCheckSkipped.push(name);
      digests.clear();
    }
  }
  const duplicateGroups = [...digests.values()].filter(group => group.length > 1).map(group => ({
    paths:group.map(entry => entry.path),
    possibleRedundantBytes:group.slice(0, -1).reduce((sum, entry) => sum + entry.compressedBytes, 0),
  })).sort((a, b) => b.possibleRedundantBytes - a.possibleRedundantBytes);
  return {
    ...aixSize(data.length), sha256:sha(data), entryCount:entries.length, compressedBytes,
    archiveOverheadBytes:data.length - compressedBytes, categories:totals,
    entries, suspiciousEntries, duplicateGroups, duplicateCheckSkipped, inspectionError,
    unsafeNames:entries.filter(entry => unsafeName(entry.path)).map(entry => entry.path),
    duplicateNames:[...names].filter(([, count]) => count > 1).map(([name]) => name),
  };
}

export async function auditAix(home, file, top = 5) {
  if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.aix') throw new Error('请选择本机 .aix 文件的绝对路径');
  const result = inventoryAix(await readAixFile(file));
  const reportPath = path.join(home, 'reports', 'aix', id() + '.json');
  await atomicJson(reportPath, { file, ...result });
  const { entries, suspiciousEntries, duplicateGroups, duplicateCheckSkipped, unsafeNames, duplicateNames, ...summary } = result;
  return {
    file, reportPath, ...summary,
    largestEntries:entries.slice(0, top),
    suspiciousEntryCount:suspiciousEntries.length, suspiciousEntries:suspiciousEntries.slice(0, top),
    duplicateGroupCount:duplicateGroups.length,
    duplicateGroups:duplicateGroups.slice(0, top).map(group => ({ ...group, pathCount:group.paths.length, paths:group.paths.slice(0, top) })),
    duplicateCheckSkippedCount:duplicateCheckSkipped.length, unsafeNameCount:unsafeNames.length, duplicateNameCount:duplicateNames.length,
  };
}

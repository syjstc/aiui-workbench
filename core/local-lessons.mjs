import path from 'node:path';
import { z } from 'zod';
import { atomicJson, id, readJson } from './util.mjs';
import { diagnosticValue } from './diagnostics.mjs';

const text = max => z.string().trim().min(1).max(max);
const lesson = z.object({
  trigger: text(72),
  guidance: text(140),
  keywords: z.array(text(24)).min(1).max(6),
  source: z.enum(['reproduced', 'user-confirmed']),
  evidence: text(160),
}).strict();

export const localLessonsShape = {
  action: z.enum(['search', 'save', 'forget']).default('search'),
  projectId: text(128).optional(),
  scope: z.enum(['global', 'project']).optional(),
  query: text(6000).optional(),
  lessonId: z.string().uuid().optional(),
  expectedUpdatedAt: z.iso.datetime().optional(),
  lesson: lesson.optional(),
  recovery: z.object({ workflowId:z.string().uuid(), diagnosticId:z.string().uuid() }).strict().optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(6).default(4),
};

const normalize = value => (value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const sameScope = (item, projectId) => (item.projectId ?? null) === (projectId ?? null);

export class LocalLessons {
  constructor(home) {
    this.file = path.join(home, 'local-lessons.json');
    this.writing = Promise.resolve();
  }

  async read() {
    return readJson(this.file, []);
  }

  change(apply) {
    const operation = this.writing.catch(() => {}).then(async () => {
      const items = await this.read();
      const result = apply(items);
      await atomicJson(this.file, items);
      return result;
    });
    this.writing = operation;
    return operation;
  }

  async matches({ projectId, scope, query, lessonId }) {
    const term = normalize(query);
    const items = await this.read();
    return items.flatMap(item => {
      if ((item.projectId && !sameScope(item, projectId)) || (lessonId && item.id !== lessonId)) return [];
      if ((scope === 'project' && !item.projectId) || (scope === 'global' && item.projectId)) return [];
      const overlap = item.keywords.filter(keyword => {
        const word = normalize(keyword);
        return term && (term.includes(word) || word.includes(term));
      }).length;
      const exact = term && normalize(item.trigger + ' ' + item.guidance).includes(term);
      if (term && !overlap && !exact) return [];
      return [{ item, score: overlap * 2 + (exact ? 1 : 0) + (item.projectId ? 1 : 0) }];
    }).sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt))
      .map(({ item }) => item);
  }

  async hints(projectId, query) {
    if (!normalize(query)) return [];
    const items = await this.matches({ projectId, query });
    return items.slice(0, 2).map(({ id, projectId, trigger, guidance, source }) => ({ id, projectId, trigger, guidance, source }));
  }

  async handle({ action, projectId, scope, query, lessonId, lesson, offset, limit, verifiedBy, userEdited, expectedUpdatedAt }) {
    if (action === 'search') {
      if (scope === 'project' && !projectId) throw new Error('请选择要查看经验的项目');
      const matches = await this.matches({ projectId, scope, query, lessonId });
      const items = matches.slice(offset, offset + limit);
      return { items, nextOffset: offset + items.length < matches.length ? offset + items.length : null };
    }
    if (action === 'forget' && !lessonId) throw new Error('删除经验需要 lessonId');
    if (action === 'save' && !lesson) throw new Error('保存经验需要触发条件、做法、关键词和验证依据');
    const clean = lesson && diagnosticValue(lesson);
    return this.change(items => {
      const { alreadySaved, ...recoveryProof } = verifiedBy || {};
      const learnedIndex = verifiedBy ? items.findIndex(item => sameScope(item, projectId) && item.verifiedBy?.diagnosticId === verifiedBy.diagnosticId) : -1;
      if (alreadySaved && learnedIndex < 0) throw new Error('这条复测经验已经删除或修订，请以本机记录为准');
      const index = items.findIndex(item => sameScope(item, projectId) &&
        (lessonId ? item.id === lessonId : normalize(item.trigger) === normalize(clean.trigger)));
      if (lessonId && index < 0) throw new Error('当前范围内找不到这条经验');
      if (lessonId && learnedIndex >= 0 && learnedIndex !== index) throw new Error('此次复测已关联到其他本机经验');
      if (!lessonId && learnedIndex >= 0) return { item:items[learnedIndex] };
      if (expectedUpdatedAt && items[index]?.updatedAt !== expectedUpdatedAt) throw new Error('经验已有更新，请刷新后重试');
      if (action === 'forget') {
        items.splice(index, 1);
        return { forgotten: lessonId };
      }
      const previous = items[index];
      if (userEdited && !lessonId && previous) throw new Error('同范围已存在相同触发条件的经验，请编辑原记录');
      const sameClaim = previous && clean.trigger === previous.trigger && clean.guidance === previous.guidance && clean.evidence === previous.evidence;
      const proof = verifiedBy ? recoveryProof : (sameClaim ? previous.verifiedBy : undefined);
      const updatedAt = new Date(Math.max(Date.now(), (Date.parse(previous?.updatedAt) || 0) + 1)).toISOString();
      const saved = {
        ...clean, id:previous?.id || id(), projectId:projectId || null, updatedAt,
        author:previous?.author || (previous ? 'ai' : userEdited ? 'user' : 'ai'),
        ...(proof ? { verifiedBy:proof } : {}),
      };
      if (previous) items[index] = saved;
      else items.push(saved);
      return { item: saved };
    });
  }

  async close() {
    await this.writing.catch(() => {});
  }
}

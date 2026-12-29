import React, { useEffect, useState } from 'react';
import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { getLocale, t } from './i18n.jsx';
import { StatusLabel } from './status-label.jsx';
import './local-lessons.css';

const proofLabels = {
  'simulator-assertions-passed':'模拟断言通过',
  'static-check-and-build-passed':'静态检查与构建通过',
  'device-ready':'眼镜连接恢复',
  'device-install-receipt':'取得安装回执',
  'device-launch-receipt':'取得启动回执',
  'device-capture-and-logs':'取得真机截图和日志',
};

export function LocalLessons({ api, projects = [], project, revision }) {
  const [scope, setScope] = useState(project ? 'project' : 'global');
  const [projectId, setProjectId] = useState(project?.id || '');
  const selected = projects.find(item => item.id === projectId) || projects[0];
  return <div className="local-lessons">
    <div className="lessons-scope">
      <div className="workspace-tabs" role="group" aria-label={t('经验范围')}>
        <button type="button" aria-pressed={scope === 'global'} onClick={() => setScope('global')}>{t('全局经验')}</button>
        <button type="button" aria-pressed={scope === 'project'} onClick={() => setScope('project')}>{t('项目经验')}</button>
      </div>
      {scope === 'project' && selected && <label className="lessons-project">
        <span>{t('所属项目')}</span>
        <select value={selected.id} onChange={event => setProjectId(event.target.value)}>
          {projects.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>}
    </div>
    <p className="lessons-description">{t(scope === 'global'
      ? '保存在这台电脑，相关任务可复用。'
      : '保存在这台电脑，仅供所选项目使用。')}</p>
    {scope === 'project' && !selected
      ? <p className="panel">{t('添加项目后可查看该项目的本机经验。')}</p>
      : <LessonList api={api} scope={scope} projectId={scope === 'project' ? selected.id : undefined}
          revision={revision} key={scope === 'project' ? selected.id : 'global'}/>}
  </div>;
}

function LessonList({ api, scope, projectId, revision }) {
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [results, setResults] = useState(null);
  const [editor, setEditor] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const limit = 6;
  const key = JSON.stringify([query, offset, refresh, revision]);
  const view = results?.key === key ? results : null;
  useEffect(() => {
    let active = true;
    const read = () => api.call('aiui_local_lessons', { action:'search', scope, projectId, query:query.trim() || undefined, offset, limit });
    const timer = setTimeout(() => read().then(
      value => { if (active) setResults({ key, ...value }); },
      () => { if (active) setResults({ key, failed:true }); },
    ), query ? 160 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [api, key, scope, projectId]);

  async function change(args) {
    setBusy(true);
    setError('');
    try {
      await api.call('aiui_local_lessons', { projectId, ...args });
      setEditor(null);
      setConfirm(null);
      setOffset(0);
      if (args.action === 'save') setQuery('');
      setRefresh(value => value + 1);
    } catch (reason) {
      setError(reason.message);
    } finally { setBusy(false); }
  }
  function edit(item = {}) {
    setConfirm(null);
    setError('');
    setEditor({
      id:item.id, updatedAt:item.updatedAt, source:item.source,
      original:item,
      trigger:item.trigger || '', guidance:item.guidance || '', evidence:item.evidence || '', keywords:item.keywords?.join(', ') || '',
    });
  }
  function save(event) {
    event.preventDefault();
    const { id, updatedAt, trigger, guidance, evidence, keywords, source, original } = editor;
    const words = [...new Set(keywords.split(/[,，\n]+/).map(word => word.trim()).filter(Boolean))];
    if (!words.length || words.length > 6 || words.some(word => word.length > 24)) {
      setError(t('请输入 1–6 个关键词，每个不超过 24 字。'));
      return;
    }
    if (![trigger, guidance, evidence].every(value => value.trim())) {
      setError(t('请填写触发条件、做法和验证依据。'));
      return;
    }
    const unchanged = trigger.trim() === original.trigger && guidance.trim() === original.guidance && evidence.trim() === original.evidence;
    change({ action:'save', lessonId:id, expectedUpdatedAt:updatedAt,
      lesson:{ trigger, guidance, evidence, keywords:words, source:unchanged && source ? source : 'user-confirmed' } });
  }
  return <>
    <div className="lessons-toolbar">
      <input type="search" aria-label={t('搜索经验')} placeholder={t('搜索经验')} value={query} maxLength={300}
        onChange={event => { setQuery(event.target.value); setOffset(0); }}/>
      <button type="button" className="button primary" disabled={busy} onClick={() => edit()}><Plus size={16}/>{t('新增经验')}</button>
    </div>
    {error && <p className="lessons-error" role="alert">{t(error)}</p>}
    {editor && <form className="panel lessons-editor" onSubmit={save}>
      <h2>{t(editor.id ? '编辑经验' : '新增经验')}</h2>
      {[
        ['trigger', '触发条件', 72], ['guidance', '推荐做法', 140], ['evidence', '验证依据', 160], ['keywords', '关键词（逗号分隔）', 155],
      ].map(([field, label, maxLength], index) => <label className="field" key={field}>{t(label)}
        {index === 1 || index === 2
          ? <textarea required rows={2} maxLength={maxLength} value={editor[field]} disabled={busy}
              onChange={event => setEditor({ ...editor, [field]:event.target.value })}/>
          : <input required autoFocus={index === 0} maxLength={maxLength} value={editor[field]} disabled={busy}
              onChange={event => setEditor({ ...editor, [field]:event.target.value })}/>}
      </label>)}
      <div className="button-row">
        <button type="submit" className="button primary" disabled={busy}>{t('保存经验')}</button>
        <button type="button" className="button" disabled={busy} onClick={() => { setEditor(null); setError(''); }}>{t('取消')}</button>
      </div>
    </form>}
    {!view ? <StatusLabel tone="working">{t('正在读取本机经验…')}</StatusLabel>
      : view.failed ? <div className="skill-message" role="alert">
        <StatusLabel tone="error">{t('本机经验暂时无法读取')}</StatusLabel>
        <button className="button" onClick={() => setRefresh(value => value + 1)}><RefreshCw size={14}/>{t('重试')}</button>
      </div>
      : !view.items.length ? <p className="panel lessons-empty">{t(query.trim() ? '没有匹配的经验' : '暂无经验')}</p>
      : <div className="lessons-items">{view.items.map(item => <article className="panel lesson-item" key={item.id}>
        <header>
          <div>
            <h2>{item.trigger}</h2>
            <p className="lesson-meta">{t(item.author === 'user' ? '本人记录' : 'AI 记录')} · {t(item.source === 'reproduced' ? '已复测' : '用户确认')}
              {item.updatedAt && <> · <time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString(getLocale(), { dateStyle:'medium', timeStyle:'short' })}</time></>}
            </p>
          </div>
          <div className="lesson-actions">
            <button type="button" className="button" disabled={busy} onClick={() => edit(item)}><Pencil size={14}/>{t('编辑')}</button>
            <button type="button" className="button" disabled={busy} onClick={() => { setConfirm(item); setError(''); }}><Trash2 size={14}/>{t('删除')}</button>
          </div>
        </header>
        <p>{item.guidance}</p>
        <details>
          <summary>{t('验证依据')}</summary>
          {item.verifiedBy && proofLabels[item.verifiedBy.verification] && <p>{t(proofLabels[item.verifiedBy.verification])}</p>}
          <p>{item.evidence}</p>
          <p className="lesson-meta">{item.keywords.join(' · ')}</p>
        </details>
        {confirm?.id === item.id && <div className="lesson-confirm">
          <p>{t('确定删除这条本机经验？')}</p>
          <button type="button" className="button lesson-delete" disabled={busy}
            onClick={() => change({ action:'forget', lessonId:item.id, expectedUpdatedAt:confirm.updatedAt })}>{t('确认删除')}</button>
          <button type="button" className="button" disabled={busy} onClick={() => setConfirm(null)}>{t('取消')}</button>
        </div>}
      </article>)}</div>}
    {view && (offset > 0 || view.nextOffset !== null && view.nextOffset !== undefined) && <div className="button-row">
      <button type="button" className="button" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - limit))}>{t('上一页')}</button>
      <button type="button" className="button" disabled={view.nextOffset == null} onClick={() => setOffset(view.nextOffset)}>{t('下一页')}</button>
    </div>}
  </>;
}

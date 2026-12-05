import { useState, useEffect } from 'react';
import { supabase } from './supabase';
import './App.css';
import './Price.css';
import { num, buildTrack, noteDelta, headline } from './priceLogic';

const VERDICTS = [
  { value: 'hold', label: 'Hold / Buy', bg: '#DCFCE7', color: '#166534', dot: '#16a34a' },
  { value: 'watch', label: 'Watch More', bg: '#FEF9C3', color: '#854d0e', dot: '#ca8a04' },
  { value: 'avoid', label: 'Avoid', bg: '#FEE2E2', color: '#991b1b', dot: '#dc2626' },
  { value: 'undecided', label: 'Undecided', bg: '#F1F5F9', color: '#475569', dot: '#94a3b8' },
];

const NOTE_TYPES = [
  { value: 'concall', label: 'Concall update', color: '#185FA5', bg: '#E6F1FB' },
  { value: 'review', label: '3-month review', color: '#534AB7', bg: '#EEEDFE' },
  { value: 'news', label: 'News / event', color: '#0F6E56', bg: '#E1F5EE' },
  { value: 'general', label: 'General note', color: '#64748b', bg: '#F1F5F9' },
];

const QUESTIONS = [
  { id: 'q1', num: '1', label: 'What do they do?', hint: '1–2 sentences, your own words', placeholder: 'They make / sell / provide...', color: '#185FA5', bg: '#E6F1FB' },
  { id: 'q2', num: '2', label: 'Who pays them?', hint: 'Their actual customers', placeholder: 'Their customers are...', color: '#185FA5', bg: '#E6F1FB' },
  { id: 'q3', num: '3', label: 'Why choose them over a competitor?', hint: 'Their edge or moat', placeholder: 'Their edge is...', color: '#185FA5', bg: '#E6F1FB' },
  { id: 'q4', num: '4', label: 'What could go wrong?', hint: 'Most important — be specific', placeholder: 'The thesis fails if...\n\nThink: customer concentration, regulatory risk, key person risk, competition, debt...', color: '#854F0B', bg: '#FAEEDA', imp: true },
  { id: 'q5', num: '5', label: 'My thesis for buying', hint: 'Growth / Turnaround / Undervaluation / Compounder', placeholder: 'I\'m buying because...\n\nWhat specific change makes this worth more in 3 years?', color: '#0F6E56', bg: '#E1F5EE' },
  { id: 'q6', num: '6', label: 'Thesis breaks if', hint: 'A business condition, not a price movement', placeholder: 'My thesis breaks if...\n\nNOT a stop loss. What business event would mean your thesis is wrong?', color: '#534AB7', bg: '#EEEDFE' },
  { id: 'q7', num: '7', label: 'I will sell if', hint: 'Define it before you own it', placeholder: 'I will sell if...\n\nValid: thesis broken, better opportunity, valuation extreme, need money.\nNot valid: stock fell 20%, markets down, someone said so.', color: '#993C1D', bg: '#FAECE7' },
];

function todayStr() { return new Date().toISOString().slice(0, 10); }

function formatDate(d) {
  if (!d) return '';
  const [y, m, day] = d.split('-');
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  return `${parseInt(day)} ${months[parseInt(m) - 1]} ${y}`;
}

const GREEN = '#166534';
const RED = '#991b1b';
const rupee = (v) => (v == null ? '–' : '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }));

function Delta({ v, label }) {
  if (v == null) return null;
  const up = v >= 0;
  return (
    <span className="px-delta" style={{ color: up ? GREEN : RED, background: up ? '#DCFCE7' : '#FEE2E2' }}>
      {up ? '▲' : '▼'} {up ? '+' : ''}{(v * 100).toFixed(1)}%{label ? ' ' + label : ''}
    </span>
  );
}

function VerdictBadge({ value, small }) {
  const v = VERDICTS.find(x => x.value === value) || VERDICTS[3];
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: v.bg, color: v.color, padding: small ? '2px 8px' : '5px 12px', borderRadius: 99, fontSize: small ? 11 : 12, fontWeight: 600 }}>
      <span style={{ width: 6, height: 6, borderRadius: '50%', background: v.dot, flexShrink: 0 }} />
      {v.label}
    </span>
  );
}

function EntryForm({ initial, onSave, onCancel, saving }) {
  const blank = { name: '', date: todayStr(), sector: '', verdict: 'undecided', price: '', q1: '', q2: '', q3: '', q4: '', q5: '', q6: '', q7: '', notes: '' };
  const [form, setForm] = useState(initial || blank);
  function set(k, v) { setForm(f => ({ ...f, [k]: v })); }

  return (
    <div className="form-wrap">
      <div className="form-header">
        <button className="back-btn" onClick={onCancel}>←</button>
        <span className="form-title">{initial ? 'Edit entry' : 'New company'}</span>
      </div>

      <div className="field-group">
        <label>Company name *</label>
        <input value={form.name} onChange={e => set('name', e.target.value)} placeholder="e.g. Anlon Healthcare" className="inp" />
      </div>

      <div className="field-row">
        <div className="field-group">
          <label>Date analysed</label>
          <input type="date" value={form.date} onChange={e => set('date', e.target.value)} className="inp" />
        </div>
        <div className="field-group">
          <label>Sector</label>
          <input value={form.sector} onChange={e => set('sector', e.target.value)} placeholder="e.g. Pharma" className="inp" />
        </div>
      </div>

      <div className="field-group">
        <label>Price when analysed (₹)</label>
        <input type="number" inputMode="decimal" step="any" value={form.price == null ? '' : form.price}
          onChange={e => set('price', e.target.value)} placeholder="Current market price on the day you analysed it" className="inp" />
      </div>

      <div className="field-group">
        <label>Verdict</label>
        <div className="verdict-grid">
          {VERDICTS.map(v => (
            <button key={v.value} onClick={() => set('verdict', v.value)}
              className={`verdict-btn ${form.verdict === v.value ? 'active' : ''}`}
              style={form.verdict === v.value ? { background: v.bg, color: v.color, borderColor: v.dot } : {}}>
              {v.label}
            </button>
          ))}
        </div>
      </div>

      <div className="questions-divider">7 Questions</div>

      {QUESTIONS.map(q => (
        <div key={q.id} className="field-group">
          <label className="q-label">
            <span className="q-num" style={{ background: q.bg, color: q.color }}>{q.num}</span>
            {q.label}
            {q.imp && <span className="imp-tag">★ most important</span>}
          </label>
          <div className="q-hint">{q.hint}</div>
          <textarea value={form[q.id]} onChange={e => set(q.id, e.target.value)}
            placeholder={q.placeholder} className="inp textarea"
            style={q.imp ? { borderColor: '#FCD34D', background: '#FFFBF0' } : {}}
            rows={q.id === 'q4' || q.id === 'q5' || q.id === 'q6' ? 5 : 3} />
        </div>
      ))}

      <div className="field-group">
        <label>Notes — concall highlights, risks, things to monitor</label>
        <textarea value={form.notes} onChange={e => set('notes', e.target.value)}
          placeholder="e.g. Working capital at 290 days — watch for improvement to 180 days by March 2026..."
          className="inp textarea" rows={4} />
      </div>

      <div className="form-actions">
        <button onClick={() => onSave(form)} disabled={!form.name.trim() || saving} className="btn-primary">
          {saving ? 'Saving...' : 'Save entry'}
        </button>
        <button onClick={onCancel} className="btn-secondary">Cancel</button>
      </div>
    </div>
  );
}

function NoteForm({ onSave, onCancel }) {
  const [type, setType] = useState('concall');
  const [text, setText] = useState('');
  const [price, setPrice] = useState('');
  return (
    <div className="note-form">
      <select value={type} onChange={e => setType(e.target.value)} className="inp" style={{ marginBottom: 8 }}>
        {NOTE_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select>
      <input type="number" inputMode="decimal" step="any" value={price} onChange={e => setPrice(e.target.value)}
        placeholder="Current market price (₹) at this update" className="inp" style={{ marginBottom: 8 }} />
      <textarea value={text} onChange={e => setText(e.target.value)}
        placeholder="What changed? Is the thesis still intact?" className="inp textarea" rows={4} />
      <div className="form-actions" style={{ marginTop: 8 }}>
        <button onClick={() => { if (text.trim() || num(price) != null) onSave({ date: todayStr(), type, text: text.trim(), price: num(price) }); }} className="btn-primary">Save note</button>
        <button onClick={onCancel} className="btn-secondary">Cancel</button>
      </div>
    </div>
  );
}

function EntryCard({ entry, onEdit, onDelete, onAddNote }) {
  const [open, setOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const notes = entry.timeline || [];
  const filled = QUESTIONS.filter(q => entry[q.id] && entry[q.id].trim()).length;
  const hl = headline(entry);
  const track = buildTrack(entry);

  return (
    <div className="card">
      <div className="card-header" onClick={() => setOpen(!open)}>
        <div className="card-header-left">
          <div className="card-name-row">
            <span className="card-name">{entry.name}</span>
            {entry.sector && <span className="sector-tag">{entry.sector}</span>}
          </div>
          <div className="card-meta">
            <VerdictBadge value={entry.verdict} small />
            <span className="meta-txt">{formatDate(entry.date)}</span>
            {notes.length > 0 && <span className="meta-txt">· {notes.length} update{notes.length > 1 ? 's' : ''}</span>}
            <span className="meta-txt">· {filled}/7 questions</span>
          </div>
          {hl.analysis != null && (
            <div className="px-line">
              {hl.latest != null
                ? <>{rupee(hl.analysis)} → {rupee(hl.latest)} <Delta v={hl.change} /></>
                : <>{rupee(hl.analysis)} at analysis</>}
            </div>
          )}
        </div>
        <span className="chevron">{open ? '▲' : '▼'}</span>
      </div>

      {open && (
        <div className="card-body">
          <div className="questions-section">
            {QUESTIONS.map(q => (
              <div key={q.id} className="q-row">
                <div className="q-row-label">
                  <span className="q-num" style={{ background: q.bg, color: q.color }}>{q.num}</span>
                  <span className="q-row-title">{q.label}</span>
                  {q.imp && <span className="imp-tag">★ most important</span>}
                </div>
                <div className={`q-answer ${!entry[q.id] ? 'empty' : ''}`}>
                  {entry[q.id] || 'Not filled in yet'}
                </div>
              </div>
            ))}
            {entry.notes && (
              <div className="q-row" style={{ borderTop: '1px solid #f1f5f9', paddingTop: 12, marginTop: 4 }}>
                <div className="q-row-label"><span style={{ fontSize: 13 }}>📝</span><span className="q-row-title">Notes at time of analysis</span></div>
                <div className="q-answer">{entry.notes}</div>
              </div>
            )}
          </div>

          {track.length > 0 && (
            <div className="px-track">
              <div className="updates-title" style={{ marginBottom: 8 }}>Price track</div>
              {track.map((p, i) => {
                const nt = p.kind === 'note' ? (NOTE_TYPES.find(t => t.value === p.type) || NOTE_TYPES[3]) : null;
                return (
                  <div key={i} className="px-row">
                    <div>
                      <div className="px-what">{p.kind === 'analysis' ? 'At analysis' : nt.label}</div>
                      <div className="note-date">{formatDate(p.date)}</div>
                    </div>
                    <div className="px-price">{rupee(p.price)}</div>
                    <div className="px-deltas">
                      <Delta v={p.vsPrev} label="vs last" />
                      {i > 1 && <Delta v={p.vsStart} label="since start" />}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="updates-section">
            <div className="updates-header">
              <span className="updates-title">Updates</span>
              <button className="btn-sm" onClick={() => setNoteOpen(!noteOpen)}>+ Add note</button>
            </div>
            {noteOpen && (
              <NoteForm onSave={(note) => { onAddNote(entry.id, note); setNoteOpen(false); }} onCancel={() => setNoteOpen(false)} />
            )}
            {notes.length === 0 && !noteOpen && (
              <div className="notes-empty">No updates yet — add one after the next quarterly result.</div>
            )}
            {notes.map((n, i) => {
              const nt = NOTE_TYPES.find(t => t.value === n.type) || NOTE_TYPES[3];
              return (
                <div key={i} className="note-card">
                  <div className="note-meta">
                    <span className="note-date">{formatDate(n.date)}</span>
                    <span className="note-type-badge" style={{ background: nt.bg, color: nt.color }}>{nt.label}</span>
                    {num(n.price) != null && <span className="px-chip">{rupee(num(n.price))}</span>}
                    <Delta v={noteDelta(entry, i)} />
                  </div>
                  {n.text && <div className="note-text">{n.text}</div>}
                </div>
              );
            })}
          </div>

          <div className="card-actions">
            <button className="btn-secondary" onClick={() => onEdit(entry)}>✏️ Edit</button>
            <button className="btn-danger" onClick={() => { if (window.confirm('Delete this entry?')) onDelete(entry.id); }}>🗑</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState('list');
  const [editing, setEditing] = useState(null);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    async function load() {
      const { data, error } = await supabase.from('entries').select('*').order('created_at', { ascending: false });
      if (error) setError('Could not load entries. Check your Supabase connection.');
      else setEntries(data || []);
      setLoading(false);
    }
    load();
  }, []);

  async function handleSave(form) {
    setSaving(true);
    setError('');
    try {
      if (editing) {
        const updateData = {
          name: form.name,
          date: form.date,
          sector: form.sector,
          price: num(form.price),
          verdict: form.verdict,
          q1: form.q1,
          q2: form.q2,
          q3: form.q3,
          q4: form.q4,
          q5: form.q5,
          q6: form.q6,
          q7: form.q7,
          notes: form.notes,
        };
        const { error } = await supabase.from('entries').update(updateData).eq('id', editing.id);
        if (error) { setError('Could not save: ' + error.message); setSaving(false); return; }
        setEntries(prev => prev.map(e => e.id === editing.id ? { ...e, ...updateData } : e));
      } else {
        const newEntry = { ...form, price: num(form.price), id: Date.now().toString(), timeline: [], created_at: new Date().toISOString() };
        const { error } = await supabase.from('entries').insert([newEntry]);
        if (error) { setError('Could not save: ' + error.message); setSaving(false); return; }
        setEntries(prev => [newEntry, ...prev]);
      }
      setSaving(false);
      setView('list');
      setEditing(null);
    } catch (e) {
      setError('Could not save: ' + e.message);
      setSaving(false);
    }
  }

  async function handleDelete(id) {
    await supabase.from('entries').delete().eq('id', id);
    setEntries(prev => prev.filter(e => e.id !== id));
  }

  async function handleAddNote(id, note) {
    const entry = entries.find(e => e.id === id);
    const timeline = [note, ...(entry.timeline || [])];
    await supabase.from('entries').update({ timeline }).eq('id', id);
    setEntries(prev => prev.map(e => e.id === id ? { ...e, timeline } : e));
  }

  const counts = {
    all: entries.length,
    hold: entries.filter(e => e.verdict === 'hold').length,
    watch: entries.filter(e => e.verdict === 'watch').length,
    avoid: entries.filter(e => e.verdict === 'avoid').length,
  };

  const filtered = entries.filter(e => {
    const mf = filter === 'all' || e.verdict === filter;
    const ms = !search || e.name.toLowerCase().includes(search.toLowerCase()) || (e.sector || '').toLowerCase().includes(search.toLowerCase());
    return mf && ms;
  });

  if (view === 'form') {
    return (
      <div className="app">
        <EntryForm initial={editing} onSave={handleSave} onCancel={() => { setView('list'); setEditing(null); }} saving={saving} />
        {error && <div className="error-msg">{error}</div>}
      </div>
    );
  }

  return (
    <div className="app">
      <div className="app-header">
        <div>
          <div className="app-title">Investment Journal</div>
          <div className="app-sub">{entries.length} companies · write before you buy</div>
        </div>
        <button className="btn-primary" onClick={() => { setEditing(null); setView('form'); }}>+ New</button>
      </div>

      {entries.length > 0 && (
        <div className="stats-strip">
          {[{ label: 'Hold / Buy', count: counts.hold, color: '#166534', bg: '#DCFCE7' },
            { label: 'Watch more', count: counts.watch, color: '#854d0e', bg: '#FEF9C3' },
            { label: 'Avoid', count: counts.avoid, color: '#991b1b', bg: '#FEE2E2' }
          ].map(s => (
            <div key={s.label} className="stat-card" style={{ background: s.bg }}>
              <div className="stat-num" style={{ color: s.color }}>{s.count}</div>
              <div className="stat-label" style={{ color: s.color }}>{s.label}</div>
            </div>
          ))}
        </div>
      )}

      {entries.length > 0 && (
        <>
          <div className="search-wrap">
            <span className="search-icon">🔍</span>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search companies..." className="search-inp" />
          </div>
          <div className="filter-row">
            {[{ key: 'all', label: `All (${counts.all})`, ac: '#0f172a', ab: '#f1f5f9' },
              { key: 'hold', label: `Hold (${counts.hold})`, ac: '#166534', ab: '#DCFCE7' },
              { key: 'watch', label: `Watch (${counts.watch})`, ac: '#854d0e', ab: '#FEF9C3' },
              { key: 'avoid', label: `Avoid (${counts.avoid})`, ac: '#991b1b', ab: '#FEE2E2' }
            ].map(f => (
              <button key={f.key} onClick={() => setFilter(f.key)} className={`filter-btn ${filter === f.key ? 'active' : ''}`}
                style={filter === f.key ? { background: f.ab, color: f.ac, borderColor: f.ac } : {}}>
                {f.label}
              </button>
            ))}
          </div>
        </>
      )}

      {error && <div className="error-msg">{error}</div>}

      {loading ? (
        <div className="loading">Loading your journal...</div>
      ) : entries.length === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">📓</div>
          <div className="empty-title">No entries yet</div>
          <div className="empty-sub">Add your first company — write before you buy.</div>
          <button className="btn-primary" onClick={() => { setEditing(null); setView('form'); }}>Add first company</button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="loading">No entries match your filter.</div>
      ) : (
        filtered.map(e => (
          <EntryCard key={e.id} entry={e}
            onEdit={(entry) => { setEditing(entry); setView('form'); }}
            onDelete={handleDelete}
            onAddNote={handleAddNote} />
        ))
      )}

      {entries.length > 0 && (
        <div className="the-rule">
          <strong>The rule:</strong> Re-read Q4, Q6, Q7 every 3 months. If all three are intact — hold. If any triggered — think seriously. Never sell because the price fell. Only act when the business changes.
        </div>
      )}
    </div>
  );
}

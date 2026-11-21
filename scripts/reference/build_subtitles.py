#!/usr/bin/env python
"""
Сборка субтитров для сайта daetotyoma.com из папок FilmCraft на NAS.

Источник на каждый ролик (по приоритету):
  1. <подпись>.ru.srt в папке проекта  - настоящие «живые» субтитры из монтажа (editor-srt);
  2. транскрипция.json                  - Whisper large-v3, слова с таймкодами (whisper).

Выход (OUT):
  <id>.ru.vtt, <id>.ru.srt              - публичные ролики
  _private/<id>.ru.vtt|srt              - ролики не для публики (приватные, неопубликованные)
  index.json                            - индекс всех роликов
  report.txt                            - сводка для человека

Запуск:  python -X utf8 build_subtitles.py <FILMCRAFT_ROOT> <VIDEOS_TABLE_CSV> <OUT_DIR>
"""
import csv, hashlib, json, os, re, sys, datetime
from pathlib import Path

# ---------- параметры нарезки ----------
MAX_LINE = 30          # знаков в строке (вертикальное видео, узкий плеер)
MAX_CHARS = 56         # знаков в реплике (две строки)
MAX_DUR = 5.0          # секунд на реплику
SPLIT_GAP = 0.9        # пауза между словами, после которой реплика начинается заново
MIN_DUR = 0.6          # минимальная длительность показа
TAIL = 0.12            # хвост после последнего слова
MIN_WORDS_PER_SEC = 0.5

CREDIT_RE = re.compile(
    r'(субтитры\s+(сделал|создавал|подогнал|делал|предоставил)|редактор\s+субтитров|корректор\s+[а-яё]\.|'
    r'dimatorzok|amara\.org|thanks for watching)', re.I)
HALLU_RE = re.compile(r'^(продолжение следует|спасибо за (просмотр|внимание|субтитры)|подписывайтесь на канал)\W*$', re.I)
# слова из «Деликатного» в CLAUDE.md сайта: причины переезда, война, призыв. Только флаг для человека.
SENSITIVE_RE = re.compile(r'(войн|призыв|мобилиз|\bтцк\b|военком|обстрел|воздушн\w+ тревог|эвакуац|беженц|украин|росси|москал|вторжен)', re.I)


def ts_vtt(t):
    t = max(0.0, t)
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3600000); m, ms = divmod(ms, 60000); s, ms = divmod(ms, 1000)
    return f'{h:02d}:{m:02d}:{s:02d}.{ms:03d}'


def ts_srt(t):
    return ts_vtt(t).replace('.', ',')


def parse_ts(s):
    s = s.strip().replace(',', '.')
    h, m, rest = s.split(':')
    return int(h) * 3600 + int(m) * 60 + float(rest)


def join_words(tokens):
    """Склейка слов Whisper: «-ля» (дефис вплотную к слову) приклеивается к предыдущему без пробела."""
    out = ''
    for t in tokens:
        if out and re.match(r'^-\w', t):
            out += t
        else:
            out += (' ' if out else '') + t
    return out


def wrap_two_lines(text):
    """Одна строка, если влезает, иначе две по смыслу (ближе к середине, по пробелу)."""
    if len(text) <= MAX_LINE:
        return text
    mid = len(text) / 2
    best, bd = None, 1e9
    for m in re.finditer(r' ', text):
        d = abs(m.start() - mid)
        if d < bd:
            best, bd = m.start(), d
    if best is None:
        return text
    return text[:best] + '\n' + text[best + 1:]


# ---------- Whisper -> реплики ----------
def whisper_words(tr):
    """Список слов [start, end, text, seg_idx, seg_first]. Выкидывает галлюцинации и титры-подписи."""
    out, dropped = [], []
    for si, seg in enumerate(tr.get('segments', [])):
        text = (seg.get('text') or '').strip()
        ns = seg.get('no_speech_prob', 0) or 0
        if not text:
            continue
        if CREDIT_RE.search(text):
            dropped.append(('credit', text)); continue
        if HALLU_RE.match(text) and ns > 0.5:
            dropped.append(('hallucination', text)); continue
        if ns > 0.85 and (seg.get('avg_logprob', 0) or 0) < -0.9:
            dropped.append(('no-speech', text)); continue
        ws = [w for w in (seg.get('words') or []) if (w.get('word') or '').strip()]
        if not ws:  # нет пословных таймкодов - равномерно по сегменту
            toks = text.split()
            a, b = seg['start'], seg['end']
            step = (b - a) / max(1, len(toks))
            ws = [{'start': a + i * step, 'end': a + (i + 1) * step, 'word': t} for i, t in enumerate(toks)]
        for wi, w in enumerate(ws):
            out.append([float(w['start']), float(w['end']), w['word'].strip(), si, wi == 0])
    return out, dropped


def build_cues(words):
    cues, cur = [], []

    def flush():
        nonlocal cur
        if not cur:
            return
        text = join_words([w[2] for w in cur])
        cues.append({'start': cur[0][0], 'end': cur[-1][1] + TAIL, 'text': text})
        cur = []

    for w in words:
        if cur:
            text_now = join_words([x[2] for x in cur])
            prev = cur[-1]
            gap = w[0] - prev[1]
            new_len = len(join_words([x[2] for x in cur] + [w[2]]))
            brk = False
            if new_len > MAX_CHARS:
                brk = True
            elif w[1] - cur[0][0] > MAX_DUR:
                brk = True
            elif gap > SPLIT_GAP:
                brk = True
            elif w[4] and len(text_now) >= 10:           # новый сегмент Whisper = новая мысль
                brk = True
            elif re.search(r'[.?!…]$', prev[2]) and len(text_now) >= 12:
                brk = True
            elif re.search(r'[,;:—–-]$', prev[2]) and len(text_now) >= 30:
                brk = True
            if brk:
                flush()
        cur.append(w)
    flush()
    return cues


def finalize_timing(cues):
    for i, c in enumerate(cues):
        nxt = cues[i + 1]['start'] if i + 1 < len(cues) else None
        end = c['end']
        if end - c['start'] < MIN_DUR:
            end = c['start'] + MIN_DUR
        if nxt is not None:
            end = min(end, nxt - 0.04)
        if end <= c['start']:
            end = c['start'] + 0.2
        c['end'] = end
    return cues


# ---------- SRT из монтажа -> реплики ----------
def parse_srt(path):
    raw = Path(path).read_text(encoding='utf-8-sig').replace('\r\n', '\n').replace('\r', '\n')
    cues = []
    for block in re.split(r'\n\s*\n', raw.strip()):
        lines = [l for l in block.split('\n') if l.strip() != '']
        if len(lines) < 2:
            continue
        i = 1 if re.fullmatch(r'\d+', lines[0].strip()) else 0
        m = re.match(r'(\S+)\s*-->\s*(\S+)', lines[i])
        if not m:
            continue
        text = ' '.join(l.strip() for l in lines[i + 1:])
        cues.append({'start': parse_ts(m.group(1)), 'end': parse_ts(m.group(2)), 'text': text})
    return cues


def write_vtt(path, cues):
    parts = ['WEBVTT', 'Kind: subtitles', 'Language: ru', '']
    for i, c in enumerate(cues, 1):
        parts += [str(i), f'{ts_vtt(c["start"])} --> {ts_vtt(c["end"])}', wrap_two_lines(c['text']), '']
    Path(path).write_text('\n'.join(parts), encoding='utf-8')


def write_srt(path, cues):
    parts = []
    for i, c in enumerate(cues, 1):
        parts += [str(i), f'{ts_srt(c["start"])} --> {ts_srt(c["end"])}', wrap_two_lines(c['text']), '']
    Path(path).write_bytes(('﻿' + '\r\n'.join(parts)).encode('utf-8'))


def sha1(path):
    return hashlib.sha1(Path(path).read_bytes()).hexdigest()


def tiktok_id(url):
    m = re.search(r'/video/(\d+)', url or '')
    return m.group(1) if m else None


def youtube_id(url):
    m = re.search(r'[?&]v=([\w-]{11})', url or '')
    return m.group(1) if m else None


def main():
    root, table_csv, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    out.mkdir(parents=True, exist_ok=True)
    (out / '_private').mkdir(exist_ok=True)

    table = {}
    with open(table_csv, encoding='utf-8-sig', newline='') as f:
        for r in csv.DictReader(f):
            table[r['Папка FilmCraft'].replace('/', '\\')] = r

    folders = []
    for y in sorted(p for p in root.iterdir() if p.is_dir() and re.fullmatch(r'\d{4}', p.name)):
        for q in sorted(p for p in y.iterdir() if p.is_dir()):
            for d in sorted(p for p in q.iterdir() if p.is_dir()):
                folders.append(d)

    entries, flagged_sens = [], []
    used_ids = set()
    for d in folders:
        rel = str(d.relative_to(root)).replace('/', '\\')
        meta = {}
        if (d / 'meta.json').exists():
            meta = json.loads((d / 'meta.json').read_text(encoding='utf-8-sig'))
        row = table.get(rel, {})
        if not meta.get('date_local') and not row.get('Дата'):
            mm = re.match(r'(\d\d)(\d\d)', d.name)
            if mm:
                meta['date_local'] = f'{d.parent.parent.name}-{mm.group(1)}-{mm.group(2)}'
        title = meta.get('title') or row.get('Название') or d.name.split(' - ', 1)[-1]
        date = meta.get('date_local') or row.get('Дата') or ''
        tt_url, yt_url = row.get('TikTok', ''), row.get('YouTube', '')
        tt_id = tiktok_id(tt_url)
        yt_id = youtube_id(yt_url) or meta.get('youtube_id')
        yt_access = (row.get('Доступ на YouTube') or (meta.get('youtube') or {}).get('privacy') or '').lower()
        tt_view = ((meta.get('tiktok') or {}).get('who_can_view') or '').lower()
        public = bool((tt_id and tt_view in ('everyone', '')) or yt_access == 'public')
        if not tt_id and not yt_id:
            public = False

        eid = tt_id or (f'yt-{yt_id}' if yt_id else f'nas-{date}-{d.name[:4]}')
        base = eid
        n = 2
        while eid in used_ids:
            eid = f'{base}-{n}'; n += 1
        used_ids.add(eid)

        srt_files = sorted(d.glob('*.ru.srt'))
        tr_path = d / 'транскрипция.json'
        flags, source, src_hash, cues, dropped = [], None, None, [], []
        model = {}
        if (d / 'transcript-model.json').exists():
            model = json.loads((d / 'transcript-model.json').read_text(encoding='utf-8-sig'))
        if srt_files:
            source, src_hash = 'editor-srt', sha1(srt_files[0])
            cues = parse_srt(srt_files[0])
        elif tr_path.exists():
            source, src_hash = 'whisper', sha1(tr_path)
            tr = json.loads(tr_path.read_text(encoding='utf-8'))
            words, dropped = whisper_words(tr)
            cues = finalize_timing(build_cues(words))
            dur = tr.get('duration') or 0
            if cues and dur and (sum(len(c['text'].split()) for c in cues) / dur) < MIN_WORDS_PER_SEC:
                flags.append('sparse')
            if dropped:
                flags.append('dropped:' + ','.join(sorted({k for k, _ in dropped})))
            # повторы: одна и та же реплика 3 раза подряд
            for i in range(len(cues) - 2):
                if cues[i]['text'] == cues[i + 1]['text'] == cues[i + 2]['text']:
                    flags.append('repetition'); break
        else:
            flags.append('no-transcript')

        sens = sorted({m.group(0).lower() for c in cues for m in SENSITIVE_RE.finditer(c['text'])})
        if sens:
            flags.append('sensitive:' + ','.join(sens))
            flagged_sens.append((rel, sens))

        if source and not cues:
            flags.append('empty')
        quality = 'ok'
        if 'no-transcript' in flags:
            quality = 'none'
        elif 'empty' in flags:
            quality = 'empty'
        elif 'sparse' in flags:
            quality = 'review'
        subs = None
        if cues:
            sub_dir = out if public else out / '_private'
            write_vtt(sub_dir / f'{eid}.ru.vtt', cues)
            write_srt(sub_dir / f'{eid}.ru.srt', cues)
            prefix = '' if public else '_private/'
            subs = {'ru': {'vtt': f'{prefix}{eid}.ru.vtt', 'srt': f'{prefix}{eid}.ru.srt'}}

        mp4 = None
        ml = [p for p in d.glob('*.mp4') if p.name != 'transition.mp4']
        if ml:
            mp4 = {'name': ml[0].name, 'bytes': ml[0].stat().st_size}

        entries.append({
            'id': eid,
            'folder': rel,
            'title': title,
            'signature': meta.get('signature') or row.get('Подпись (с хештегами)') or title,
            'hashtags': meta.get('hashtags') or [],
            'date': date,
            'tiktok_id': tt_id,
            'tiktok_url': tt_url or None,
            'youtube_id': yt_id,
            'youtube_url': yt_url or None,
            'public': public,
            'youtube_access': yt_access or None,
            'duration_s': (meta.get('youtube') or {}).get('duration_s') or (float(row['Длительность, с']) if row.get('Длительность, с') else None),
            'stats': {
                'as_of': '2026-11-09',
                'tiktok_views': int(row['Просмотры TikTok (на 09.11.2026)']) if (row.get('Просмотры TikTok (на 09.11.2026)') or '').strip().isdigit() else None,
                'youtube_views': int(row['Просмотры YouTube (на 09.11.2026)']) if (row.get('Просмотры YouTube (на 09.11.2026)') or '').strip().isdigit() else None,
            },
            'note': row.get('Примечание') or None,
            'subtitles': subs,
            'cues': len(cues),
            'words': sum(len(c['text'].split()) for c in cues),
            'source': source,
            'source_sha1': src_hash,
            'model': model.get('model'),
            'quality': quality,
            'flags': flags,
            'manual': False,
            'video_file': mp4,
        })

    entries.sort(key=lambda e: (e['date'], e['folder']))
    def pack(items):
        return {
            'generated': datetime.datetime.now().isoformat(timespec='seconds'),
            'language': 'ru',
            'count': len(items),
            'entries': items,
        }
    # публичный индекс уходит в git, приватный (неопубликованные и закрытые ролики) лежит в _private/ и в .gitignore
    (out / 'index.json').write_text(json.dumps(pack([e for e in entries if e['public']]), ensure_ascii=False, indent=1), encoding='utf-8')
    (out / '_private' / 'index.json').write_text(json.dumps(pack([e for e in entries if not e['public']]), ensure_ascii=False, indent=1), encoding='utf-8')

    # --- отчёт ---
    from collections import Counter
    L = []
    L.append(f'Папок проектов: {len(entries)}')
    L.append(f'С субтитрами: {sum(1 for e in entries if e["subtitles"])}')
    L.append(f'Публичных (идут на сайт): {sum(1 for e in entries if e["public"] and e["subtitles"])}')
    L.append(f'Не для публики (в _private): {sum(1 for e in entries if not e["public"] and e["subtitles"])}')
    L.append(f'Источник: {dict(Counter(e["source"] for e in entries))}')
    L.append(f'Качество: {dict(Counter(e["quality"] for e in entries))}')
    L.append(f'Реплик всего: {sum(e["cues"] for e in entries)}; слов: {sum(e["words"] for e in entries)}')
    L.append('')
    L.append('--- без субтитров / пустые / на проверку:')
    for e in entries:
        if e['quality'] != 'ok':
            L.append(f'  [{e["quality"]}] {e["folder"]}  flags={e["flags"]}  public={e["public"]}')
    L.append('')
    L.append('--- не публичные:')
    for e in entries:
        if not e['public']:
            L.append(f'  {e["folder"]}  yt={e["youtube_access"]} tt={bool(e["tiktok_id"])} note={e["note"]}')
    L.append('')
    L.append('--- чувствительные слова (Деликатное): проверить Тёме')
    for rel, s in flagged_sens:
        L.append(f'  {rel}: {s}')
    (out / '_private' / 'report.txt').write_text('\n'.join(L), encoding='utf-8')
    print('\n'.join(L))


if __name__ == '__main__':
    main()

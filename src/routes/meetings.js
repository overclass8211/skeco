const router = require('express').Router();
const fs = require('fs');
const pool = require('../db');
const upload = require('../middleware/upload');
const { handleError, friendlyError } = require('../middleware/errorHandler');
const { getUserId } = require('../middleware/auth');
const { requireFeature } = require('../middleware/featureGuard');
const {
  genAI,
  MODEL_FAST,
  SAFETY_SETTINGS,
  logTokenUsage,
  isUserOverLimit,
} = require('../services/gemini');
const { transcribeAudio } = require('../services/stt');
const { sendExport, normalizeFormat } = require('../utils/exportHelper');

// HTML → 평문 (목록 미리보기·캘린더 설명용). 저장 원본(HTML/마크다운)은 보존하고
// "텍스트로 노출"하는 지점에서만 태그를 제거한다. 마크다운 문자열은 그대로 통과.
function stripHtml(s) {
  if (!s) return '';
  if (!/[<&]/.test(s)) return String(s).replace(/\s+/g, ' ').trim();
  return String(s)
    .replace(/<\/(h[1-6]|p|div|blockquote|li|tr|ul|ol)>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<li[^>]*>/gi, '· ')
    .replace(/<[^>]*>/g, ' ') // 온전한 태그 제거
    .replace(/<[^>]*$/g, ' ') // 잘린 태그 잔여 제거 (SUBSTRING 후)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

const MEETING_COLS = [
  { key: 'id', label: 'ID' },
  { key: 'title', label: '제목' },
  { key: 'meeting_date', label: '미팅일' },
  { key: 'customer_name', label: '고객사' },
  { key: 'audio_duration_sec', label: '길이(초)' },
  { key: 'created_by_name', label: '작성자' },
  { key: 'summary_preview', label: '요약 미리보기' },
  { key: 'created_at', label: '생성일' },
];

// 1) 음성 → 텍스트
router.post(
  '/transcribe',
  requireFeature('ai.meeting'),
  (req, res, next) => {
    // 장시간 (20분+) 녹음 → Gemini 처리시간 길어짐.
    // Node http 기본 requestTimeout (5분) 으로 끊기지 않도록 라우트별 15분 override.
    // (앞단 nginx 의 proxy_read_timeout 도 별도로 600s+ 권장 — README/배포 가이드 참조)
    try {
      req.setTimeout(15 * 60 * 1000);
      res.setTimeout(15 * 60 * 1000);
    } catch (_) {}
    upload.single('audio')(req, res, err => {
      if (err && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ success: false, error: '파일 크기가 25MB를 초과합니다' });
      }
      if (err) return res.status(400).json({ success: false, error: err.message });
      next();
    });
  },
  async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(400).json({ success: false, error: 'GEMINI_API_KEY 미설정' });
    }
    if (!req.file)
      return res.status(400).json({ success: false, error: '오디오 파일이 필요합니다' });

    const audioPath = req.file.path;
    try {
      const result = await transcribeAudio(audioPath, req.file.mimetype, req.file.size);
      res.json({ success: true, data: result });
    } catch (err) {
      console.error('STT error:', err);
      // 에러는 반드시 JSON — 프론트에서 sttRes.json() 파싱이 깨지지 않도록 보장
      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          error: err.message || '음성 인식 처리 중 오류',
          code: 'STT_ERROR',
        });
      }
    } finally {
      fs.unlink(audioPath, () => {});
    }
  }
);

// 1-a) 음성 → 텍스트 [비동기] — 긴 녹음(120분급) 안정 처리
// 흐름: POST 시 즉시 job_id 반환 → 클라이언트가 /transcribe-status/:id 폴링.
// 기존 동기 /transcribe 는 하위 호환 위해 그대로 유지.
router.post(
  '/transcribe-async',
  requireFeature('ai.meeting'),
  (req, res, next) => {
    upload.audio.single('audio')(req, res, err => {
      if (err && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ success: false, error: '파일 크기가 100MB를 초과합니다' });
      }
      if (err) return res.status(400).json({ success: false, error: err.message });
      next();
    });
  },
  (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(400).json({ success: false, error: 'GEMINI_API_KEY 미설정' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, error: '오디오 파일이 필요합니다' });
    }
    const { createJob } = require('../services/sttJobs');
    const job = createJob({
      filePath: req.file.path,
      mimetype: req.file.mimetype,
      fileSize: req.file.size,
      userId: getUserId(req),
    });
    res.status(202).json({
      success: true,
      job_id: job.id,
      poll_url: `/api/meeting/transcribe-status/${job.id}`,
    });
  }
);

router.get('/transcribe-status/:id', (req, res) => {
  const { getJob } = require('../services/sttJobs');
  const job = getJob(req.params.id);
  if (!job) {
    return res
      .status(404)
      .json({ success: false, error: '작업을 찾을 수 없습니다 (만료 또는 ID 오류)' });
  }
  const base = {
    job_id: job.id,
    status: job.status,
    elapsed_sec: Math.max(0, Math.round(((job.finishedAt || Date.now()) - job.createdAt) / 1000)),
  };
  if (job.status === 'done') {
    return res.json({ success: true, ...base, data: job.result });
  }
  if (job.status === 'error' || job.status === 'cancelled') {
    return res.json({ success: false, ...base, error: job.error || '작업 실패' });
  }
  // pending 또는 processing — 응답은 즉시 (프록시 timeout 무관)
  return res.json({ success: true, ...base });
});

// 2) 텍스트 → 요약
router.post('/summarize', async (req, res) => {
  try {
    const { transcript, speakers, customer_name, meeting_date } = req.body;
    if (!transcript) return res.status(400).json({ success: false, error: '텍스트 필요' });

    const userId = getUserId(req);
    if (await isUserOverLimit(userId)) {
      return res.status(429).json({ success: false, error: '월간 토큰 한도 초과' });
    }

    const speakerText = (speakers || []).map(s => `[화자 ${s.speaker}] ${s.text}`).join('\n');

    const prompt = `다음은 영업 미팅의 음성-텍스트 변환 결과입니다. 화자가 분리되어 있습니다.
회의록 요약 보고서를 마크다운 형식으로 작성하세요.

${customer_name ? `고객사: ${customer_name}` : ''}
${meeting_date ? `미팅 일시: ${meeting_date}` : ''}

미팅 내용:
${speakerText || transcript}

다음 4개 섹션을 반드시 포함하세요. 각 섹션 제목은 H2(##)로 시작:

## 미팅 주요 어젠다
- 미팅에서 다뤄진 핵심 의제 3~5개를 불릿으로 정리

## 핵심 내용
- 각 어젠다별 주요 논의 사항, 결정 사항, 제기된 이슈를 단락으로 서술
- 화자별 주요 발언이 있다면 화자 구분하여 표시

## 다음 해야할 일
- 액션 아이템을 \`- [ ] 담당자: 할 일 (기한)\` 형식의 체크리스트로 작성
- 최소 3개 이상

## 영업 인사이트
- 이번 미팅에서 도출된 영업적 시사점, 후속 전략, 주의사항을 간결하게 서술

전체적으로 실무 영업 담당자가 바로 활용할 수 있도록 구체적이고 명확하게 작성하세요.`;

    const model = genAI.getGenerativeModel({
      model: MODEL_FAST,
      safetySettings: SAFETY_SETTINGS,
      generationConfig: {
        maxOutputTokens: 4096,
        temperature: 0.5,
        thinkingConfig: { thinkingBudget: 0 },
      },
    });
    const result = await model.generateContent(prompt);
    await logTokenUsage('meeting-summary', result.response.usageMetadata, MODEL_FAST, userId);
    res.json({ success: true, data: { summary_md: result.response.text() } });
  } catch (err) {
    console.error('Meeting summarize error:', err);
    res.status(500).json({ success: false, error: friendlyError(err) });
  }
});

// 3) 회의록 CRUD
router.get('/', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT m.id, m.title, m.meeting_date, m.customer_name, m.lead_id,
              m.calendar_event_id, m.created_at,
              SUBSTRING(m.summary_md, 1, 400) AS summary_preview,
              t.name AS created_by_name
       FROM meeting_minutes m LEFT JOIN team_members t ON m.created_by = t.id
       ORDER BY m.created_at DESC`
    );
    rows.forEach(r => (r.summary_preview = stripHtml(r.summary_preview)));
    res.json({ success: true, data: rows });
  } catch (err) {
    handleError(res, err);
  }
});

// ── 익스포트 (xlsx/csv/json) — ⚠️ /:id 보다 먼저 등록 ────────
router.get('/export', async (req, res) => {
  try {
    const { search, customer_name } = req.query;
    const cond = [],
      params = [];
    if (customer_name) {
      cond.push('m.customer_name = ?');
      params.push(customer_name);
    }
    if (search) {
      cond.push('(m.title LIKE ? OR m.summary_md LIKE ? OR m.key_points LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
    const [rows] = await pool.query(
      `SELECT m.id, m.title, m.meeting_date, m.customer_name,
              m.audio_duration_sec, m.created_at,
              SUBSTRING(m.summary_md, 1, 400) AS summary_preview,
              t.name AS created_by_name
         FROM meeting_minutes m
         LEFT JOIN team_members t ON m.created_by = t.id
        ${where}
        ORDER BY m.created_at DESC
        LIMIT 2000`,
      params
    );
    rows.forEach(r => (r.summary_preview = stripHtml(r.summary_preview)));
    await sendExport(res, {
      columns: MEETING_COLS,
      rows,
      sheetName: '회의록',
      filename: '회의록_' + new Date().toISOString().slice(0, 10),
      format: normalizeFormat(req.query.format),
    });
  } catch (err) {
    handleError(res, err);
  }
});

// 회의록 액션아이템 전체 교체 (upsert = 삭제 후 삽입)
async function _replaceActionItems(meetingId, items) {
  if (!Array.isArray(items)) return;
  await pool.query('DELETE FROM meeting_action_items WHERE meeting_id=?', [meetingId]);
  let seq = 0;
  for (const it of items) {
    const desc = String((it && it.description) || '').trim();
    if (!desc) continue;
    await pool.query(
      `INSERT INTO meeting_action_items
        (meeting_id, seq, description, assignee_id, assignee_name, due_date, status)
       VALUES (?,?,?,?,?,?,?)`,
      [
        meetingId,
        seq++,
        desc.slice(0, 500),
        it.assignee_id || null,
        it.assignee_name ? String(it.assignee_name).slice(0, 100) : null,
        it.due_date || null,
        ['open', 'in_progress', 'done'].includes(it.status) ? it.status : 'open',
      ]
    );
  }
}

router.get('/:id', async (req, res) => {
  try {
    const [[row]] = await pool.query(
      `SELECT m.*, t.name AS created_by_name FROM meeting_minutes m
       LEFT JOIN team_members t ON m.created_by = t.id WHERE m.id = ?`,
      [req.params.id]
    );
    if (!row) return res.status(404).json({ success: false, error: '회의록 없음' });
    // 구조화 액션아이템 (담당자명 조인)
    const [items] = await pool.query(
      `SELECT a.*, tm.name AS assignee_display
         FROM meeting_action_items a
         LEFT JOIN team_members tm ON a.assignee_id = tm.id
        WHERE a.meeting_id = ? ORDER BY a.seq, a.id`,
      [req.params.id]
    );
    row.action_items = items;
    res.json({ success: true, data: row });
  } catch (err) {
    handleError(res, err);
  }
});

router.post('/', async (req, res) => {
  try {
    const {
      title,
      meeting_date,
      raw_transcript,
      speakers_json,
      summary_md,
      customer_name,
      lead_id,
      attendees_customer,
      attendees_internal,
      location,
      start_time,
      end_time,
      source,
    } = req.body;
    const [result] = await pool.query(
      `INSERT INTO meeting_minutes
       (title, meeting_date, raw_transcript, speakers_json, summary_md,
        customer_name, lead_id, created_by,
        attendees_customer, attendees_internal, location, start_time, end_time, source)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        title || `회의록 ${new Date().toISOString().slice(0, 10)}`,
        meeting_date || new Date().toISOString().slice(0, 10),
        raw_transcript || null,
        speakers_json ? JSON.stringify(speakers_json) : null,
        summary_md || null,
        customer_name || null,
        lead_id || null,
        getUserId(req),
        attendees_customer || null,
        attendees_internal || null,
        location || null,
        start_time || null,
        end_time || null,
        source === 'manual' ? 'manual' : 'stt',
      ]
    );
    // 구조화 액션아이템 저장
    try {
      await _replaceActionItems(result.insertId, req.body.action_items);
    } catch (_) {
      /* 액션아이템 저장 실패해도 회의록 저장은 성공 */
    }
    // Webhook 발행
    try {
      const wh = require('../services/webhookDispatcher');
      wh.emit('meeting.created', {
        id: result.insertId,
        title: title || `회의록 ${new Date().toISOString().slice(0, 10)}`,
        meeting_date: meeting_date || new Date().toISOString().slice(0, 10),
        customer_name: customer_name || null,
        lead_id: lead_id || null,
      });
    } catch (_) {
      /* 무시 */
    }
    res.json({ success: true, id: result.insertId });
  } catch (err) {
    handleError(res, err);
  }
});

router.put('/:id', async (req, res) => {
  try {
    const fields = [
      'title',
      'meeting_date',
      'raw_transcript',
      'summary_md',
      'customer_name',
      'lead_id',
    ];
    const updates = [];
    const values = [];
    fields.forEach(f => {
      if (req.body[f] !== undefined) {
        updates.push(`${f}=?`);
        values.push(req.body[f] || null);
      }
    });
    if (updates.length) {
      values.push(req.params.id);
      await pool.query(`UPDATE meeting_minutes SET ${updates.join(',')} WHERE id=?`, values);
    }
    // 액션아이템 배열이 오면 전체 교체
    if (req.body.action_items !== undefined) {
      await _replaceActionItems(parseInt(req.params.id, 10), req.body.action_items);
    }
    res.json({ success: true });
  } catch (err) {
    handleError(res, err);
  }
});

// PATCH /:id/action-items/:aid — 액션아이템 상태 변경 (F/up)
router.patch('/:id/action-items/:aid', async (req, res) => {
  try {
    const status = String(req.body && req.body.status ? req.body.status : '').trim();
    if (!['open', 'in_progress', 'done'].includes(status)) {
      return res.status(400).json({ success: false, error: '상태 값 오류' });
    }
    await pool.query('UPDATE meeting_action_items SET status=? WHERE id=? AND meeting_id=?', [
      status,
      req.params.aid,
      req.params.id,
    ]);
    res.json({ success: true, data: { id: Number(req.params.aid), status } });
  } catch (err) {
    handleError(res, err);
  }
});

router.delete('/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM meeting_minutes WHERE id = ?', [req.params.id]);
    res.json({ success: true });
  } catch (err) {
    handleError(res, err);
  }
});

// 4) 회의록 → 캘린더 등록
router.post('/:id/register-calendar', async (req, res) => {
  try {
    const { customer_name, lead_id } = req.body;
    const [[meeting]] = await pool.query('SELECT * FROM meeting_minutes WHERE id = ?', [
      req.params.id,
    ]);
    if (!meeting) return res.status(404).json({ success: false, error: '회의록 없음' });

    const md = meeting.summary_md || '';
    const todoMatch = md.match(/##\s*다음 해야할\s*일\s*\n([\s\S]*?)(?=\n##|$)/);
    const todoSection = todoMatch ? todoMatch[1].trim() : '';
    const finalCustomer = (customer_name || meeting.customer_name || '').trim();

    // ① 제목: [미팅] 고객사명
    const meetingTitle = `[미팅] ${finalCustomer}`.trim();

    // mysql2 DATE 컬럼 → YYYY-MM-DD 문자열 변환 (duck-typing)
    const toYMD = d => {
      if (!d) return new Date().toISOString().slice(0, 10);
      if (typeof d.getFullYear === 'function') {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      }
      const s = String(d);
      const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
      if (m) return m[1];
      const p = new Date(s);
      if (!isNaN(p.getTime()))
        return `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, '0')}-${String(p.getDate()).padStart(2, '0')}`;
      return new Date().toISOString().slice(0, 10);
    };
    const baseDate = toYMD(meeting.meeting_date);

    // ② lead_id 자동 매핑 (전달값 없으면 고객사명 기준 최신 리드)
    let resolvedLeadId = lead_id || meeting.lead_id || null;
    if (!resolvedLeadId && finalCustomer) {
      const [matched] = await pool.query(
        `SELECT id FROM leads WHERE customer_name = ? ORDER BY created_at DESC LIMIT 1`,
        [finalCustomer]
      );
      if (matched.length) resolvedLeadId = matched[0].id;
    }

    // ③ 메인 미팅 캘린더 이벤트
    // 핵심 내용 섹션에서 50자 요약 추출
    const coreMatch = md.match(/##\s*핵심\s*내용\s*\n([\s\S]*?)(?=\n##|$)/);
    const agendaMatch = md.match(/##\s*미팅\s*주요\s*어젠다\s*\n([\s\S]*?)(?=\n##|$)/);
    const rawSummary = stripHtml(
      (coreMatch?.[1] || agendaMatch?.[1] || md).replace(/[#*`]/g, '').replace(/\n+/g, ' ')
    );
    const shortSummary = rawSummary.length > 50 ? rawSummary.substring(0, 50) + '...' : rawSummary;
    const description = `${shortSummary}\n\n[회의록 상세보기] meeting:${req.params.id}`;

    const [calMain] = await pool.query(
      `INSERT INTO calendar_events (title, description, start_datetime, end_datetime, all_day, event_type, status, lead_id, customer_name, color)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [
        meetingTitle,
        description,
        `${baseDate} 10:00:00`,
        `${baseDate} 11:00:00`,
        0,
        '미팅',
        'completed',
        resolvedLeadId,
        finalCustomer || null,
        '#1a73e8',
      ]
    );

    // ④ 액션 아이템 → 캘린더 (제목: [액션] 고객사 · 할일 최대 50자)
    const todoLines = todoSection
      .split('\n')
      .map(l => l.trim())
      .filter(l => l.match(/^-\s*\[\s*[xX ]?\s*\]/) || l.match(/^[\d]+\.\s/) || l.match(/^-\s/));

    let actionEventCount = 0;
    for (let i = 0; i < todoLines.length; i++) {
      const raw = todoLines[i]
        .replace(/^-\s*\[\s*[xX ]?\s*\]\s*/, '')
        .replace(/^[\d]+\.\s*/, '')
        .replace(/^-\s*/, '')
        .replace(/\s*\([^)]{0,20}\)\s*$/, '') // 말미 괄호(기한 등) 제거
        .trim()
        .substring(0, 50);
      if (!raw) continue;
      const actionTitle = (
        finalCustomer ? `[액션] ${finalCustomer} · ${raw}` : `[액션] ${raw}`
      ).substring(0, 200);
      const target = new Date(baseDate);
      target.setDate(target.getDate() + i + 1);
      const dStr = target.toISOString().slice(0, 10);
      await pool.query(
        `INSERT INTO calendar_events (title, description, start_datetime, end_datetime, all_day, event_type, status, lead_id, customer_name, color)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [
          actionTitle,
          `${meeting.title} 후속 액션 아이템`,
          `${dStr} 14:00:00`,
          `${dStr} 15:00:00`,
          0,
          '기타',
          'planned',
          resolvedLeadId,
          finalCustomer || null,
          '#fd7e14',
        ]
      );
      actionEventCount++;
    }

    // ⑤ 회의록 업데이트
    await pool.query(
      'UPDATE meeting_minutes SET calendar_event_id=?, customer_name=?, lead_id=? WHERE id=?',
      [
        calMain.insertId,
        finalCustomer || meeting.customer_name,
        resolvedLeadId || meeting.lead_id,
        req.params.id,
      ]
    );

    // ⑥ 영업 활동 이력 자동 등록 (리드 연결 시)
    if (resolvedLeadId) {
      const actTitle = `[미팅] ${finalCustomer} - ${meeting.title}`;
      const actContent = md
        .replace(/#{1,3}\s*/g, '')
        .replace(/\*\*/g, '')
        .replace(/- \[[ xX]\]/g, '-')
        .substring(0, 300);
      try {
        await pool.query(
          `INSERT INTO activities (lead_id, activity_type, title, content, performed_by, activity_date, calendar_event_id)
           VALUES (?,?,?,?,?,?,?)`,
          [
            resolvedLeadId,
            'meeting',
            actTitle,
            actContent,
            null,
            `${baseDate} 10:00:00`,
            calMain.insertId,
          ]
        );
      } catch (e) {
        if (e.code === 'ER_BAD_FIELD_ERROR') {
          await pool.query(
            `ALTER TABLE activities ADD COLUMN calendar_event_id INT NULL DEFAULT NULL`
          );
          await pool.query(
            `INSERT INTO activities (lead_id, activity_type, title, content, performed_by, activity_date, calendar_event_id)
             VALUES (?,?,?,?,?,?,?)`,
            [
              resolvedLeadId,
              'meeting',
              actTitle,
              actContent,
              null,
              `${baseDate} 10:00:00`,
              calMain.insertId,
            ]
          );
        }
        // 활동 등록 실패해도 캘린더 등록은 성공 처리
      }
    }

    res.json({
      success: true,
      data: {
        main_event_id: calMain.insertId,
        action_events_created: actionEventCount,
        lead_id: resolvedLeadId,
      },
    });
  } catch (err) {
    handleError(res, err);
  }
});

// ── PUT /:id/link-calendar — 기존 일정 ↔ 회의록 양방향 연결/해제 ──
// body: { calendar_event_id: number|null }
//  - 단일 소스: meeting_minutes.calendar_event_id (회의:일정 = 1:1)
//  - 일정 description 의 "[회의록 상세보기] meeting:N" 태그를 동기화(캘린더 링크 UI 호환)
router.put('/:id/link-calendar', async (req, res) => {
  try {
    const meetingId = parseInt(req.params.id, 10);
    const raw = req.body ? req.body.calendar_event_id : null;
    const eventId = raw === null || raw === undefined || raw === '' ? null : parseInt(raw, 10);
    if (!meetingId) return res.status(400).json({ success: false, error: '회의록 ID 오류' });

    const [[meeting]] = await pool.query(
      'SELECT id, calendar_event_id FROM meeting_minutes WHERE id=?',
      [meetingId]
    );
    if (!meeting) return res.status(404).json({ success: false, error: '회의록 없음' });

    // 회의록 링크 태그(임의 meeting id) 제거용
    const ANY_TAG = /\n*\[회의록 상세보기\]\s*meeting:\d+/g;
    const stripTag = async evId => {
      if (!evId) return;
      const [[ev]] = await pool.query('SELECT id, description FROM calendar_events WHERE id=?', [
        evId,
      ]);
      if (ev) {
        const cleaned = (ev.description || '').replace(ANY_TAG, '').trim();
        await pool.query('UPDATE calendar_events SET description=? WHERE id=?', [
          cleaned || null,
          evId,
        ]);
      }
    };

    // 기존에 이 회의록이 붙어 있던 일정의 태그 정리
    if (meeting.calendar_event_id && meeting.calendar_event_id !== eventId) {
      await stripTag(meeting.calendar_event_id);
    }

    // 완전 해제
    if (eventId === null) {
      await pool.query('UPDATE meeting_minutes SET calendar_event_id=NULL WHERE id=?', [meetingId]);
      return res.json({ success: true, data: { meeting_id: meetingId, calendar_event_id: null } });
    }

    // 대상 일정 확인
    const [[ev]] = await pool.query('SELECT id, description FROM calendar_events WHERE id=?', [
      eventId,
    ]);
    if (!ev) return res.status(404).json({ success: false, error: '일정 없음' });

    // 1:1 보장 — 이 일정에 붙어 있던 다른 회의록 링크 해제
    await pool.query(
      'UPDATE meeting_minutes SET calendar_event_id=NULL WHERE calendar_event_id=? AND id<>?',
      [eventId, meetingId]
    );
    // 회의록 → 일정 연결
    await pool.query('UPDATE meeting_minutes SET calendar_event_id=? WHERE id=?', [
      eventId,
      meetingId,
    ]);
    // 일정 description 태그 동기화(기존 태그 제거 후 현재 회의록 태그 추가)
    const base = (ev.description || '').replace(ANY_TAG, '').trim();
    const desc = (base ? base + '\n\n' : '') + `[회의록 상세보기] meeting:${meetingId}`;
    await pool.query('UPDATE calendar_events SET description=? WHERE id=?', [desc, eventId]);

    res.json({ success: true, data: { meeting_id: meetingId, calendar_event_id: eventId } });
  } catch (err) {
    handleError(res, err);
  }
});

// ── 익스포트 (xlsx/csv/json) ────────────────────────────────
module.exports = router;

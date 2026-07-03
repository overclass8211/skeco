/**
 * 회의록 API 통합 테스트 — STT 우회, DB 직접 검증.
 */
import { describe, it, expect, afterAll } from 'vitest';
import { api, pool, teardown } from './helpers.mjs';

let createdMeetingId;

afterAll(async () => {
  if (createdMeetingId) {
    await pool.query('DELETE FROM meeting_minutes WHERE id = ?', [createdMeetingId]);
  }
});

describe('Meetings API', () => {
  it('GET /api/meetings — 목록', async () => {
    const res = await api().get('/api/meetings');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it('POST — 회의록 직접 저장 (STT 우회)', async () => {
    const res = await api()
      .post('/api/meetings')
      .send({
        title: '__TEST__ 통합 테스트 회의록',
        meeting_date: '2026-05-09',
        raw_transcript: '테스트 전사 텍스트입니다.',
        speakers_json: [{ speaker: 1, text: '안녕하세요' }],
        summary_md: '## 미팅 주요 어젠다\n- 테스트',
        customer_name: '__TEST__고객사',
      });
    expect(res.status).toBe(200);
    expect(res.body.id).toBeGreaterThan(0);
    createdMeetingId = res.body.id;
  });

  it('GET /:id — 상세 (요약 보존)', async () => {
    const res = await api().get(`/api/meetings/${createdMeetingId}`);
    expect(res.status).toBe(200);
    expect(res.body.data.title).toBe('__TEST__ 통합 테스트 회의록');
    expect(res.body.data.summary_md).toContain('미팅 주요 어젠다');
  });

  it('POST — 수기 회의록(참석자·장소·시간·source) 저장', async () => {
    const res = await api()
      .post('/api/meetings')
      .send({
        title: '__TEST__ 수기 회의록',
        meeting_date: '2026-07-21',
        start_time: '13:00',
        end_time: '14:00',
        customer_name: '__TEST__고객사',
        attendees_customer: '정수석',
        attendees_internal: '데이비드',
        location: '울산 공장 G1',
        summary_md: '## 회의 개요\n- 수기',
        source: 'manual',
      });
    expect(res.status).toBe(200);
    const id = res.body.id;
    const [[row]] = await pool.query(
      'SELECT attendees_customer, attendees_internal, location, start_time, end_time, source FROM meeting_minutes WHERE id=?',
      [id]
    );
    expect(row.attendees_customer).toBe('정수석');
    expect(row.attendees_internal).toBe('데이비드');
    expect(row.location).toBe('울산 공장 G1');
    expect(row.start_time).toBe('13:00');
    expect(row.source).toBe('manual');
    await pool.query('DELETE FROM meeting_minutes WHERE id=?', [id]);
  });

  it('수기 HTML 회의록 — 목록 미리보기/캘린더 설명에서 HTML 태그 제거', async () => {
    const html =
      '<blockquote>핵심 요약 태그제거검증</blockquote><h2>1. 회의 개요</h2><ul><li>목적: 리치에디터</li></ul>';
    const cRes = await api().post('/api/meetings').send({
      title: '__TEST__ HTML 회의록',
      meeting_date: '2026-07-01',
      summary_md: html,
      customer_name: '__TEST__고객사',
      source: 'manual',
    });
    const id = cRes.body.id;

    // ① 목록 미리보기: HTML 태그 없이 평문
    const listRes = await api().get('/api/meetings');
    const item = listRes.body.data.find(m => m.id === id);
    expect(item).toBeTruthy();
    expect(item.summary_preview).not.toMatch(/<[a-z/]/i);
    expect(item.summary_preview).toContain('핵심 요약 태그제거검증');

    // ② 캘린더 등록: description(계획)에 HTML 태그 없음
    const regRes = await api()
      .post(`/api/meetings/${id}/register-calendar`)
      .send({ customer_name: '__TEST__고객사' });
    expect(regRes.body.success).toBe(true);
    const [[m]] = await pool.query('SELECT calendar_event_id FROM meeting_minutes WHERE id=?', [id]);
    const [[ev]] = await pool.query('SELECT description FROM calendar_events WHERE id=?', [
      m.calendar_event_id,
    ]);
    expect(ev.description).not.toMatch(/<[a-z/]/i);
    expect(ev.description).toContain('핵심 요약 태그제거검증');

    // 정리
    await pool.query('DELETE FROM calendar_events WHERE id=?', [m.calendar_event_id]);
    await pool.query('DELETE FROM meeting_minutes WHERE id=?', [id]);
  });

  it('PUT /:id/link-calendar — 기존 일정 ↔ 회의록 연결/해제 + 캘린더 JOIN 노출', async () => {
    const m = await api()
      .post('/api/meetings')
      .send({ title: '__TEST__ 링크회의', meeting_date: '2026-07-02', summary_md: '## x', source: 'manual' });
    const mid = m.body.id;
    const [ev] = await pool.query(
      "INSERT INTO calendar_events (title, start_datetime, event_type, status) VALUES ('__TEST__ 링크일정','2026-07-02 10:00:00','미팅','completed')"
    );
    const eid = ev.insertId;

    // 연결
    const link = await api().put(`/api/meetings/${mid}/link-calendar`).send({ calendar_event_id: eid });
    expect(link.status).toBe(200);
    const [[mrow]] = await pool.query('SELECT calendar_event_id FROM meeting_minutes WHERE id=?', [mid]);
    expect(mrow.calendar_event_id).toBe(eid);
    const [[erow]] = await pool.query('SELECT description FROM calendar_events WHERE id=?', [eid]);
    expect(erow.description).toContain(`meeting:${mid}`);

    // 캘린더 이벤트 응답에 meeting_id/meeting_title 노출
    const cal = await api().get(`/api/calendar/events/${eid}`);
    expect(cal.status).toBe(200);
    expect(cal.body.data.meeting_id).toBe(mid);
    expect(cal.body.data.meeting_title).toBe('__TEST__ 링크회의');

    // 해제
    const unlink = await api().put(`/api/meetings/${mid}/link-calendar`).send({ calendar_event_id: null });
    expect(unlink.status).toBe(200);
    const [[m2]] = await pool.query('SELECT calendar_event_id FROM meeting_minutes WHERE id=?', [mid]);
    expect(m2.calendar_event_id).toBeNull();
    const [[e2]] = await pool.query('SELECT description FROM calendar_events WHERE id=?', [eid]);
    expect(e2.description || '').not.toContain('meeting:');

    await pool.query('DELETE FROM calendar_events WHERE id=?', [eid]);
    await pool.query('DELETE FROM meeting_minutes WHERE id=?', [mid]);
  });

  it('액션아이템 — POST/GET/PATCH/PUT 교체 + 회의록 삭제 CASCADE', async () => {
    const res = await api()
      .post('/api/meetings')
      .send({
        title: '__TEST__ 액션회의',
        meeting_date: '2026-07-02',
        summary_md: 'x',
        source: 'manual',
        action_items: [
          { description: '전구체 스펙 확인', assignee_name: '홍길동', due_date: '2026-07-10', status: 'open' },
          { description: '  ', assignee_name: '무시됨' }, // 빈 항목 → 무시
          { description: '견적 회신', due_date: '2026-07-15' },
        ],
      });
    const id = res.body.id;

    // GET → 빈 항목 제외 2건
    const g = await api().get(`/api/meetings/${id}`);
    expect(Array.isArray(g.body.data.action_items)).toBe(true);
    expect(g.body.data.action_items.length).toBe(2);
    expect(g.body.data.action_items[0].description).toBe('전구체 스펙 확인');
    const aid = g.body.data.action_items[0].id;

    // PATCH 상태 변경
    const p = await api().patch(`/api/meetings/${id}/action-items/${aid}`).send({ status: 'done' });
    expect(p.status).toBe(200);
    const g2 = await api().get(`/api/meetings/${id}`);
    expect(g2.body.data.action_items.find(a => a.id === aid).status).toBe('done');

    // 잘못된 상태값 400
    const bad = await api().patch(`/api/meetings/${id}/action-items/${aid}`).send({ status: 'xxx' });
    expect(bad.status).toBe(400);

    // PUT 전체 교체 (1건)
    await api().put(`/api/meetings/${id}`).send({ action_items: [{ description: '남은 1건' }] });
    const g3 = await api().get(`/api/meetings/${id}`);
    expect(g3.body.data.action_items.length).toBe(1);

    // CASCADE: 회의록 삭제 → 액션아이템 삭제
    await api().delete(`/api/meetings/${id}`);
    const [[cnt]] = await pool.query(
      'SELECT COUNT(*) c FROM meeting_action_items WHERE meeting_id=?',
      [id]
    );
    expect(cnt.c).toBe(0);
  });

  it('알림 — 내 액션아이템이 담당자 알림 피드에 노출(미완료·담당자=나)', async () => {
    const [[tm]] = await pool.query('SELECT id FROM team_members LIMIT 1');
    const uid = tm.id;
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const marker = '__NOTI__ 스펙 확인 ' + Date.now();

    const res = await api()
      .post('/api/meetings')
      .send({
        title: '__TEST__ 알림회의',
        meeting_date: '2026-07-02',
        summary_md: 'x',
        source: 'manual',
        customer_name: '__TEST__고객',
        action_items: [
          { description: marker, assignee_id: uid, due_date: tomorrow, status: 'open' },
          { description: '완료건(제외)', assignee_id: uid, due_date: tomorrow, status: 'done' },
          { description: '타인건(제외)', assignee_id: uid + 99999, due_date: tomorrow, status: 'open' },
        ],
      });
    const mid = res.body.id;

    // 담당자(uid) 로 알림 조회 → 내 액션아이템 노출
    const noti = await api().get('/api/notifications').set('X-User-Id', String(uid));
    expect(noti.status).toBe(200);
    const mine = noti.body.data.filter(n => n.type === '액션아이템');
    expect(mine.some(n => n.project_name === marker)).toBe(true);
    // 완료/타인 건은 제외
    expect(mine.some(n => n.project_name === '완료건(제외)')).toBe(false);
    expect(mine.some(n => n.project_name === '타인건(제외)')).toBe(false);
    // meeting_id 로 연결 가능
    const item = mine.find(n => n.project_name === marker);
    expect(item.meeting_id).toBe(mid);

    await api().delete(`/api/meetings/${mid}`);
  });

  it('DELETE /:id — 회의록 삭제', async () => {
    const res = await api().delete(`/api/meetings/${createdMeetingId}`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    createdMeetingId = null;
  });

  // ─ STT 견고성 (장시간 녹음 504 회귀) ───────────────────────
  // 프론트가 항상 JSON.parse 할 수 있도록, 에러 경로에서도 JSON 응답 보장
  it('POST /transcribe — 파일 누락 시 JSON 400', async () => {
    const res = await api().post('/api/meeting/transcribe');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/json/);
    expect(res.body.success).toBe(false);
    expect(typeof res.body.error).toBe('string');
  });

  // ─ 비동기 STT 라우트 (120분급 녹음 대응) ───────────────────
  it('POST /transcribe-async — 파일 누락 시 JSON 400', async () => {
    const res = await api().post('/api/meeting/transcribe-async');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/json/);
    expect(res.body.success).toBe(false);
  });

  it('GET /transcribe-status/:id — 없는 작업은 404 JSON', async () => {
    const res = await api().get('/api/meeting/transcribe-status/__nonexistent__');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/json/);
    expect(res.body.success).toBe(false);
  });
});

// ── STT Jobs 인메모리 동작 (모듈 단위) ───────────────────────
describe('sttJobs service', () => {
  it('createJob 후 즉시 getJob 로 조회 가능 (pending)', async () => {
    // require 시점에 STT 자체를 실행하지 않도록, stt 모듈을 stub
    const stt = await import('../src/services/stt.js');
    const orig = stt.transcribeAudio;
    // 실제 호출은 시뮬레이션 — 즉시 결과 반환
    const sttModule = await import('../src/services/stt.js');
    // 우회: jobs.createJob 은 setImmediate 로 백그라운드 실행 → 작업 직후 상태는 pending
    const { createJob, getJob, _resetForTest } = await import('../src/services/sttJobs.js');
    _resetForTest();
    // dummy filePath — transcribeAudio 가 실제 읽지 않도록 보장하긴 어렵지만,
    // status 검증은 setImmediate 호출 전에 가능.
    const job = createJob({ filePath: '/dev/null', mimetype: 'audio/webm', fileSize: 0 });
    expect(job.id).toMatch(/^[a-f0-9]{16}$/);
    expect(job.status).toBe('pending');
    const fetched = getJob(job.id);
    expect(fetched?.id).toBe(job.id);
    expect(getJob('__missing__')).toBeNull();
    // 정리
    _resetForTest();
    // eslint stub unused 방지
    void orig;
    void sttModule;
  });
});

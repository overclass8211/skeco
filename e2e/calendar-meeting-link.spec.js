// =============================================================
// E2E — 영업캘린더 > 회의록 연동 링크
//
// 검증:
//   1) 회의록 → 캘린더 등록 시, 일정 수정 모달에 [회의록 상세보기 ›] 링크 노출
//   2) 계획(설명) 필드에는 raw "meeting:N" 이 보이지 않음
//   3) 링크 클릭 → 회의록 상세 화면으로 전환
//   4) 일정 저장 후에도 회의록 참조(meeting:N) 보존
// =============================================================
const { test, expect } = require('@playwright/test');
const { loginAsAdmin } = require('./helpers/auth');

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('oci_onboarding_done', '1');
    } catch (_) {
      /* noop */
    }
  });
  await loginAsAdmin(page);
});

test('영업캘린더 — 회의록 연동 링크 + 계획 정리 + 참조 보존', async ({ page }) => {
  const cust = '__E2ECAL__' + Date.now();

  // 1) 오늘 날짜 수기 회의록 생성 + 캘린더 등록 (API)
  const setup = await page.evaluate(async c => {
    const today = new Date().toISOString().slice(0, 10);
    const html =
      '<blockquote>핵심 요약 E2E</blockquote><h2>1. 회의 개요</h2><ul><li>목적: 링크검증</li></ul>';
    const created = await API.meetings.create({
      title: 'E2E 회의록 ' + c,
      meeting_date: today,
      summary_md: html,
      customer_name: c,
      source: 'manual',
    });
    const reg = await API.meetings.registerCalendar(created.id, { customer_name: c });
    const det = await API.meetings.get(created.id);
    return { meetingId: created.id, ok: reg.success, calEventId: det.data.calendar_event_id };
  }, cust);
  expect(setup.ok).toBe(true);

  // 2) 캘린더에서 해당 이벤트 열기
  await page.evaluate(() => App.navigate('calendar'));
  await page.waitForSelector('.fc-event', { timeout: 15000 });
  const ev = page.locator('.fc-event', { hasText: `[미팅] ${cust}` }).first();
  await expect(ev).toBeVisible({ timeout: 10000 });
  await ev.click();

  // 3) 일정 수정 모달: [연결된 회의록] 행 + 회의록 제목 링크, 계획에 raw meeting:N 없음
  await expect(page.locator('#cal-linked-meeting-row .form-label')).toHaveText('연결된 회의록');
  const link = page.locator('#cal-nav-meeting');
  await expect(link).toBeVisible({ timeout: 5000 });
  await expect(link).toHaveAttribute('data-meeting-id', String(setup.meetingId));
  // 링크 텍스트가 회의록 제목으로 비동기 채워짐
  await expect(page.locator('#cal-linked-meeting-title')).toHaveText(`E2E 회의록 ${cust}`, {
    timeout: 5000,
  });
  const plan = await page.locator('#cal-description').inputValue();
  expect(plan).not.toMatch(/meeting:\d+/);

  // 4) 저장 → 참조 보존 확인 (API 재조회)
  await page.locator('#cal-update-btn').click();
  await page.waitForTimeout(600);
  const desc = await page.evaluate(async id => {
    const r = await API.get(`/calendar/events/${id}`);
    return (r.data || r).description || '';
  }, setup.calEventId);
  expect(desc).toMatch(new RegExp(`meeting:${setup.meetingId}\\b`));

  // 5) 링크 클릭 → 회의록 상세로 전환
  await page.evaluate(() => App.navigate('calendar'));
  await page.waitForSelector('.fc-event', { timeout: 15000 });
  await page.locator('.fc-event', { hasText: `[미팅] ${cust}` }).first().click();
  await expect(page.locator('#cal-nav-meeting')).toBeVisible({ timeout: 5000 });
  await page.locator('#cal-nav-meeting').click();
  await expect(page).toHaveURL(/#meeting-list/, { timeout: 8000 });
  await expect(page.locator('#ml-detail')).toBeVisible({ timeout: 8000 });

  // 정리
  await page.evaluate(
    async s => {
      try {
        await API.del(`/calendar/events/${s.calEventId}`);
      } catch (_) {
        /* noop */
      }
      try {
        await API.meetings.delete(s.meetingId);
      } catch (_) {
        /* noop */
      }
    },
    { calEventId: setup.calEventId, meetingId: setup.meetingId }
  );
});

test('영업캘린더 — 완료 일정에서 회의록 연결/해제 (Phase 2)', async ({ page }) => {
  const tag = '__P2E2E__' + Date.now();

  // 완료 일정 + 회의록 생성 (API)
  const setup = await page.evaluate(async t => {
    const today = new Date().toISOString().slice(0, 10);
    const ev = await API.post('/calendar/events', {
      title: t + ' 일정',
      start_datetime: today + ' 10:00:00',
      end_datetime: today + ' 11:00:00',
      event_type: '미팅',
      status: 'completed',
      customer_name: 'AMD',
    });
    const m = await API.meetings.create({
      title: t + ' 회의록',
      meeting_date: today,
      summary_md: '<blockquote>요약</blockquote>',
      customer_name: 'AMD',
      source: 'manual',
    });
    return { eventId: ev.data ? ev.data.id : ev.id, meetingId: m.id };
  }, tag);
  expect(setup.eventId).toBeTruthy();

  // 캘린더에서 완료 일정 열기
  await page.evaluate(() => App.navigate('calendar'));
  await page.waitForSelector('.fc-event', { timeout: 15000 });
  await page.locator('.fc-event', { hasText: `${tag} 일정` }).first().click();

  // 완료 상태 → [＋ 회의록 연결] 노출
  const linkBtn = page.locator('#cal-meeting-link-btn');
  await expect(linkBtn).toBeVisible({ timeout: 5000 });

  // 피커 → 검색 → 선택
  await linkBtn.click();
  await page.locator('#mp-search').fill(tag);
  await page.locator('.mp-item', { hasText: `${tag} 회의록` }).first().click();

  // 재오픈된 모달: 연결된 회의록 링크 + 해제 버튼
  await expect(page.locator('#cal-nav-meeting')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#cal-linked-meeting-title')).toHaveText(`${tag} 회의록`);
  await expect(page.locator('#cal-meeting-unlink')).toBeVisible();

  // 연결 해제 → [＋ 회의록 연결] 재노출
  await page.locator('#cal-meeting-unlink').click();
  await expect(page.locator('#cal-meeting-link-btn')).toBeVisible({ timeout: 8000 });
  await expect(page.locator('#cal-nav-meeting')).toHaveCount(0);

  // 정리
  await page.evaluate(async s => {
    try {
      await API.del(`/calendar/events/${s.eventId}`);
    } catch (_) {
      /* noop */
    }
    try {
      await API.meetings.delete(s.meetingId);
    } catch (_) {
      /* noop */
    }
  }, setup);
});

test('회의록 → 기존 일정에 연결 (Phase 3)', async ({ page }) => {
  const tag = '__P3E2E__' + Date.now();

  const setup = await page.evaluate(async t => {
    const today = new Date().toISOString().slice(0, 10);
    const ev = await API.post('/calendar/events', {
      title: t + ' 일정',
      start_datetime: today + ' 14:00:00',
      end_datetime: today + ' 15:00:00',
      event_type: '영업방문',
      status: 'completed',
      customer_name: 'AMD',
    });
    const m = await API.meetings.create({
      title: t + ' 회의록',
      meeting_date: today,
      summary_md: '<blockquote>요약</blockquote>',
      customer_name: 'AMD',
      source: 'manual',
    });
    return { eventId: ev.data ? ev.data.id : ev.id, meetingId: m.id };
  }, tag);
  expect(setup.eventId).toBeTruthy();

  // 회의록 목록 → 상세 → 캘린더 등록 모달
  await page.evaluate(() => App.navigate('meeting-list'));
  await page.waitForSelector('#ml-list', { timeout: 15000 });
  await page.evaluate(id => MeetingListPage.showDetail(id), setup.meetingId);
  await page.locator('#ml-reg-cal-btn').click();

  // "기존 일정에 연결" 탭 → 검색 → 선택
  await page.locator('.ml-cal-tab[data-regtab="link"]').click();
  await expect(page.locator('#ml-cal-pane-link')).toBeVisible();
  await page.locator('#ml-cal-evt-search').fill(tag);
  await page.locator('.ml-evt-item', { hasText: `${tag} 일정` }).first().click();

  // DB 반영 확인 (양방향)
  await page.waitForTimeout(800);
  const linked = await page.evaluate(async s => {
    const ev = await API.get(`/calendar/events/${s.eventId}`);
    return { meetingId: (ev.data || ev).meeting_id };
  }, setup);
  expect(linked.meetingId).toBe(setup.meetingId);

  // 정리
  await page.evaluate(async s => {
    try { await API.del(`/calendar/events/${s.eventId}`); } catch (_) { /* noop */ }
    try { await API.meetings.delete(s.meetingId); } catch (_) { /* noop */ }
  }, setup);
});

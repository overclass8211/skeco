// ============================================================
// CalendarPage — 영업 캘린더 (Google Calendar 스타일)
// ============================================================
const CalendarPage = (() => {
  let calendar = null;
  let currentFilter = '';
  let leads = [];
  // 영업기회 콤보박스 — 고객사 선택에 의해 필터링되는 상태 (Step 1)
  let _leadFilterCustomerId = null;

  const TYPE_COLORS = {
    미팅: '#1a73e8',
    영업방문: '#33b679',
    입찰: '#d93025',
    제안: '#f9ab00',
    내부: '#616161',
    기타: '#9c27b0',
  };
  const EVENT_TYPES = Object.keys(TYPE_COLORS);

  async function fetchLeads() {
    try {
      const res = await API.leads.list();
      leads = res.data || [];
    } catch (_) {
      leads = [];
    }
  }

  async function fetchEvents(fetchInfo, successCallback, failureCallback) {
    try {
      const start = fetchInfo.startStr.slice(0, 10);
      const end = fetchInfo.endStr.slice(0, 10);
      let qs = `start=${start}&end=${end}`;
      if (currentFilter) qs += `&assigned_to=${encodeURIComponent(currentFilter)}`;
      const res = await API.get(`/calendar/events?${qs}`);
      const events = (res.data || []).map(e => {
        const isDone = e.status === 'completed';
        const baseColor = e.color || TYPE_COLORS[e.event_type] || '#1a73e8';
        const icon = isDone ? '✓' : '●';
        const assignee = e.assignee_name ? ` · ${e.assignee_name}` : '';
        // 제목에 아이콘 + 담당자 직접 포함 (custom eventContent 회피로 안정적 렌더링)
        const composedTitle = `${icon} ${e.title}${assignee}`;
        return {
          id: String(e.id),
          title: composedTitle,
          start: e.start_datetime,
          end: e.end_datetime || undefined,
          allDay: !!e.all_day,
          backgroundColor: baseColor,
          borderColor: baseColor,
          textColor: '#fff',
          classNames: isDone ? ['cal-event-completed'] : [],
          extendedProps: e,
        };
      });
      successCallback(events);
    } catch (err) {
      failureCallback(err);
    }
  }

  function toLocalDT(dt) {
    if (!dt) return '';
    const d = new Date(dt);
    if (isNaN(d)) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function toDateStr(dt) {
    if (!dt) return '';
    const d = new Date(dt);
    if (isNaN(d)) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function teamOptions(selectedId) {
    const team = App?.team || [];
    return (
      `<option value="">-- 담당자 선택 --</option>` +
      team
        .map(
          m =>
            `<option value="${m.id}" ${String(m.id) === String(selectedId) ? 'selected' : ''}>${esc(m.name)}</option>`
        )
        .join('')
    );
  }
  function teamFilterOptions() {
    const team = App?.team || [];
    return (
      `<option value="">담당자 전체</option>` +
      team
        .map(
          m =>
            `<option value="${m.id}" ${String(m.id) === String(currentFilter) ? 'selected' : ''}>${esc(m.name)}</option>`
        )
        .join('')
    );
  }
  // 초기 lead_id 가 있을 때 input 에 표시할 텍스트 ("고객사 - 프로젝트")
  function _leadInitialText(leadId) {
    if (!leadId) return '';
    const l = leads.find(x => String(x.id) === String(leadId));
    if (!l) return '';
    return `${l.customer_name || ''}${l.project_name ? ' - ' + l.project_name : ''}`;
  }

  // 고객담당자(영업딜과 동일 출처: customers.contact_person + 직책) 파생 텍스트
  function _custContactText(customerName, customerId) {
    const list = (typeof App !== 'undefined' && App.customers) || [];
    const c = list.find(
      x =>
        (customerId && Number(x.id) === Number(customerId)) ||
        (customerName && x.name === customerName)
    );
    if (!c) return '';
    return [c.contact_person, c.contact_position].filter(Boolean).join(' · ');
  }
  // 상태 토글(계획⇄완료) 배선 — data-status 를 뒤집고 표시 동기화(collectForm 이 값 읽음)
  function wireStatusToggle() {
    const t = document.getElementById('cal-status-toggle');
    if (!t) return;
    const sync = () => {
      const done = t.dataset.status === 'completed';
      t.classList.toggle('on', done);
      t.setAttribute('aria-checked', String(done));
      t.querySelector('.cal-toggle-text').textContent = done ? '완료' : '계획';
      // 완료 상태일 때만 [회의록 연결] 버튼 노출 (미연결 시)
      const linkBtn = document.getElementById('cal-meeting-link-btn');
      const linkHint = document.getElementById('cal-meeting-link-hint');
      if (linkBtn) linkBtn.style.display = done ? '' : 'none';
      if (linkHint) linkHint.style.display = done ? 'none' : '';
    };
    sync();
    t.addEventListener('click', () => {
      t.dataset.status = t.dataset.status === 'completed' ? 'planned' : 'completed';
      sync();
      if (t.dataset.status === 'completed')
        setTimeout(() => document.getElementById('cal-completion-note')?.focus(), 40);
    });
  }
  // 고객담당자 자동 표시 — 고객사 변경 시 갱신
  function wireCustomerContact() {
    const custEl = document.getElementById('cal-customer');
    const out = document.getElementById('cal-customer-contact');
    if (!custEl || !out) return;
    const refresh = () => {
      const cid = document.getElementById('cal-customer-id')?.value || null;
      out.value = _custContactText(custEl.value.trim(), cid);
    };
    custEl.addEventListener('input', refresh);
    custEl.addEventListener('change', refresh);
    refresh();
  }

  // 활동 목적(세부 속성) 옵션
  const ACTIVITY_PURPOSES = ['인사', '제품시연', '정보수집', '제안', '견적', '협상', '업무협의', '계약', '교육', '기타'];
  function _purposeOptions(sel) {
    return (
      '<option value="">— 선택 —</option>' +
      ACTIVITY_PURPOSES.map(p => `<option value="${p}" ${sel === p ? 'selected' : ''}>${p}</option>`).join('')
    );
  }
  // 시간 드랍박스 — 30분 단위(00/30)만
  function _timeOptions(sel) {
    let o = '';
    for (let h = 0; h < 24; h++) {
      for (const m of ['00', '30']) {
        const v = `${String(h).padStart(2, '0')}:${m}`;
        o += `<option value="${v}" ${sel === v ? 'selected' : ''}>${v}</option>`;
      }
    }
    return o;
  }
  // datetime → 'HH:MM'(30분 스냅). 없으면 기본값
  function _hhmm(dt, fallback = '09:00') {
    if (!dt) return fallback;
    const t = toLocalDT(dt).slice(11, 16);
    if (!t) return fallback;
    const [H, M] = t.split(':').map(Number);
    const rm = Math.round((M || 0) / 30) * 30;
    const d = new Date(2000, 0, 1, H || 0, rm);
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function buildEventForm(d = {}) {
    const status = d.status || 'planned';
    const sDate = d.start_datetime
      ? toDateStr(d.start_datetime)
      : d._startDate || (d._start ? d._start.slice(0, 10) : '');
    const eDate = d.end_datetime
      ? toDateStr(d.end_datetime)
      : d._endDate || (d._end ? d._end.slice(0, 10) : '');
    const sTime = _hhmm(d.start_datetime, d._start ? d._start.slice(11, 16) : '09:00');
    const eTime = _hhmm(d.end_datetime, d._end ? d._end.slice(11, 16) : '10:00');
    // 연결된 회의록 — Phase 1 JOIN(meeting_id/title) 우선, 없으면 계획 본문 태그 파싱
    const _meetingMatch = (d.description || '').match(/\[회의록 상세보기\]\s*meeting:(\d+)/);
    const _meetingId = d.meeting_id || (_meetingMatch ? _meetingMatch[1] : '');
    const _meetingTitle = d.meeting_title || '';
    const _cleanDesc = (d.description || '')
      .replace(/\n?\[회의록 상세보기\]\s*meeting:\d+/, '')
      .trim();
    return `
      <form id="cal-event-form" autocomplete="off" class="form-grid">
        <div style="display:grid;grid-template-columns:2fr 2fr auto;gap:14px;align-items:end">
          <div class="form-row">
            <label class="form-label required">제목</label>
            <input class="form-input" id="cal-title" value="${esc(d.title || '')}" placeholder="예: 삼성케미칼 견적서 발송" required>
          </div>
          <div class="form-row">
            <label class="form-label" style="display:flex;align-items:center;gap:6px">영업딜
              <a id="cal-nav-lead" class="cal-detail-nav" style="font-size:11px;font-weight:500;color:var(--oci-red);cursor:pointer">상세 ›</a>
            </label>
            <input class="form-input" id="cal-lead-input" placeholder="고객사/프로젝트 검색 (선택)" autocomplete="off" value="${esc(_leadInitialText(d.lead_id))}">
            <input type="hidden" id="cal-lead-id" value="${esc(d.lead_id || '')}">
          </div>
          <div class="form-row">
            <label class="form-label">상태</label>
            <button type="button" id="cal-status-toggle" class="cal-toggle${status === 'completed' ? ' on' : ''}"
                    role="switch" aria-checked="${status === 'completed'}" data-status="${status}"
                    aria-label="완료 상태 토글" style="margin-top:4px;align-self:flex-start">
              <span class="cal-toggle-text">${status === 'completed' ? '완료' : '계획'}</span>
              <span class="cal-toggle-track"><span class="cal-toggle-knob"></span></span>
            </button>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px">
          <div class="form-row">
            <label class="form-label" style="display:flex;align-items:center;gap:6px">고객사
              <a id="cal-nav-cust" class="cal-detail-nav" style="font-size:11px;font-weight:500;color:var(--oci-red);cursor:pointer">상세 ›</a>
            </label>
            <input class="form-input" id="cal-customer" value="${esc(d.customer_name || '')}" placeholder="고객사명">
          </div>
          <div class="form-row">
            <label class="form-label">고객담당자 <span style="font-weight:400;color:var(--text-3)">· 자동</span></label>
            <input class="form-input" id="cal-customer-contact" value="${esc(_custContactText(d.customer_name, d.customer_id))}" readonly
                   placeholder="고객사 선택 시 자동" title="연결 고객사의 담당자(영업딜과 동일 출처)" style="background:var(--surface-2)">
          </div>
          <div class="form-row">
            <label class="form-label">영업담당자</label>
            <select class="form-input" id="cal-assigned-to">${teamOptions(d.assigned_to)}</select>
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px">
          <div class="form-row">
            <label class="form-label">활동유형</label>
            <select class="form-input" id="cal-event-type">
              ${EVENT_TYPES.map(t => `<option value="${t}" ${d.event_type === t ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
          </div>
          <div class="form-row">
            <label class="form-label">활동목적</label>
            <select class="form-input" id="cal-purpose">${_purposeOptions(d.activity_purpose)}</select>
          </div>
          <div class="form-row">
            <label class="form-label">동반자 <span style="font-weight:400;color:var(--text-3)">· 선택</span></label>
            <select class="form-input" id="cal-companion">${teamOptions(d.companion_id)}</select>
          </div>
        </div>

        <div id="cal-datetime-group" style="display:grid;grid-template-columns:1fr 1fr auto;gap:14px;align-items:end">
          <div class="form-row">
            <label class="form-label">시작일</label>
            <div style="display:flex;gap:6px">
              <input type="date" class="form-input" id="cal-start-date" style="flex:1" value="${esc(sDate)}">
              <select class="form-input cal-time" id="cal-start-time" style="width:92px">${_timeOptions(sTime)}</select>
            </div>
          </div>
          <div class="form-row">
            <label class="form-label">종료일</label>
            <div style="display:flex;gap:6px">
              <input type="date" class="form-input" id="cal-end-date" style="flex:1" value="${esc(eDate)}">
              <select class="form-input cal-time" id="cal-end-time" style="width:92px">${_timeOptions(eTime)}</select>
            </div>
          </div>
          <div class="form-row">
            <label class="form-check" style="white-space:nowrap;padding-bottom:9px">
              <input type="checkbox" id="cal-allday" ${d.all_day ? 'checked' : ''}> 종일 일정
            </label>
          </div>
        </div>

        <div class="form-row-2">
          <div class="form-row">
            <label class="form-label">계획</label>
            <textarea class="form-input" id="cal-description" rows="4"
                      placeholder="안건·준비 사항 등 계획 내용">${esc(_cleanDesc)}</textarea>
            <input type="hidden" id="cal-meeting-ref" value="${esc(_meetingId)}">
          </div>
          <div class="form-row">
            <label class="form-label">완료 <span style="font-weight:400;color:var(--text-3)">· 완료 시 작성</span></label>
            <textarea class="form-input" id="cal-completion-note" rows="4"
                      placeholder="진행 결과·후속 액션 (완료 시)">${esc(d.completion_note || '')}</textarea>
          </div>
        </div>
        ${
          d.id
            ? `<div class="form-row" id="cal-linked-meeting-row" style="margin-top:2px">
            <label class="form-label">연결된 회의록</label>
            <div id="cal-meeting-link-area" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              ${
                _meetingId
                  ? `<a id="cal-nav-meeting" class="cal-detail-nav" data-meeting-id="${esc(_meetingId)}"
                       style="display:inline-flex;align-items:center;gap:4px;font-size:13px;font-weight:500;color:var(--oci-red);cursor:pointer;text-decoration:none">
                      <span style="font-size:14px">📋</span>
                      <span id="cal-linked-meeting-title">${esc(_meetingTitle || '회의록 상세보기')}</span>
                      <span style="opacity:.7">›</span>
                    </a>
                    <button type="button" class="btn btn-ghost btn-sm" id="cal-meeting-unlink" data-meeting-id="${esc(_meetingId)}" data-event-id="${esc(d.id)}">연결 해제</button>`
                  : `<button type="button" class="btn btn-ghost btn-sm" id="cal-meeting-link-btn" data-event-id="${esc(d.id)}" style="${status === 'completed' ? '' : 'display:none'}">＋ 회의록 연결</button>
                     <span id="cal-meeting-link-hint" style="font-size:11px;color:var(--text-3);${status === 'completed' ? 'display:none' : ''}">완료 상태에서 회의록을 연결할 수 있습니다</span>`
              }
            </div>
          </div>`
            : ''
        }
      </form>`;
  }

  // 영업딜/고객사 "상세 ›" 클릭 → 해당 상세 화면으로 전환
  function wireDetailNav() {
    document.getElementById('cal-nav-lead')?.addEventListener('click', e => {
      e.preventDefault();
      const id = document.getElementById('cal-lead-id')?.value;
      if (!id) {
        Toast.info?.('연결된 영업딜이 없습니다');
        return;
      }
      Modal.close();
      App.openLeadDetail(Number(id));
    });
    document.getElementById('cal-nav-cust')?.addEventListener('click', e => {
      e.preventDefault();
      const name = (document.getElementById('cal-customer')?.value || '').trim();
      const cid =
        document.getElementById('cal-customer-id')?.value ||
        ((typeof App !== 'undefined' && App.customers) || []).find(c => c.name === name)?.id;
      if (!cid) {
        Toast.info?.('연결된 고객사를 찾을 수 없습니다');
        return;
      }
      Modal.close();
      App.navigate('customers').then(() => {
        if (typeof CustomersPage !== 'undefined' && CustomersPage.showCustomerDetail)
          CustomersPage.showCustomerDetail(Number(cid));
      });
    });
    // 연결된 회의록 "상세보기 ›" → 회의록 목록 + 상세 화면으로 전환
    document.getElementById('cal-nav-meeting')?.addEventListener('click', e => {
      e.preventDefault();
      const mid = document.getElementById('cal-nav-meeting')?.dataset.meetingId;
      if (!mid) return;
      Modal.close();
      App.navigate('meeting-list');
      setTimeout(() => {
        if (typeof MeetingListPage !== 'undefined' && MeetingListPage.showDetail)
          MeetingListPage.showDetail(parseInt(mid, 10));
      }, 400);
    });
    // [＋ 회의록 연결] → 회의록 선택 피커
    document.getElementById('cal-meeting-link-btn')?.addEventListener('click', () => {
      const eid = document.getElementById('cal-meeting-link-btn')?.dataset.eventId;
      if (eid) _openMeetingPicker(parseInt(eid, 10));
    });
    // [연결 해제]
    document.getElementById('cal-meeting-unlink')?.addEventListener('click', async () => {
      const btn = document.getElementById('cal-meeting-unlink');
      const mid = parseInt(btn?.dataset.meetingId, 10);
      const eid = parseInt(btn?.dataset.eventId, 10);
      if (!mid) return;
      try {
        await API.meetings.linkCalendar(mid, null);
        Toast.success?.('회의록 연결이 해제되었습니다');
        await _reopenEvent(eid);
      } catch (e) {
        Toast.error?.('연결 해제 실패: ' + (e.message || e));
      }
    });
  }

  // 링크/해제 후 최신 이벤트로 수정 모달 재오픈 + 캘린더 갱신
  async function _reopenEvent(eventId) {
    calendar?.refetchEvents();
    if (!eventId) {
      Modal.close();
      return;
    }
    try {
      const r = await API.get(`/calendar/events/${eventId}`);
      Modal.close();
      setTimeout(() => openEditModal(r.data || r), 60);
    } catch (_) {
      Modal.close();
    }
  }

  // 회의록 선택 피커 — 목록/검색 후 기존 일정에 연결
  async function _openMeetingPicker(eventId) {
    let meetings = [];
    try {
      const r = await API.meetings.list();
      meetings = r.data || [];
    } catch (_) {
      meetings = [];
    }
    const rowsHtml = list =>
      list.length
        ? list
            .map(
              m => `<div class="mp-item" data-mid="${m.id}" style="padding:10px 12px;border-bottom:1px solid var(--border);cursor:pointer">
              <div style="font-weight:600;font-size:13px;color:var(--text-1)">${esc(m.title || '(제목 없음)')}</div>
              <div style="font-size:11px;color:var(--text-3);margin-top:2px">${esc(Fmt.date(m.meeting_date))}${m.customer_name ? ' · ' + esc(m.customer_name) : ''}${m.calendar_event_id ? ' · 이미 연결됨' : ''}</div>
            </div>`
            )
            .join('')
        : '<div style="padding:20px;text-align:center;color:var(--text-3);font-size:12px">회의록이 없습니다</div>';

    Modal.open({
      title: '회의록 연결',
      width: 520,
      body: `
        <input class="form-input" id="mp-search" placeholder="회의록 제목 / 고객사 검색" style="margin-bottom:10px">
        <div id="mp-list" style="max-height:360px;overflow-y:auto;border:1px solid var(--border);border-radius:8px">${rowsHtml(meetings)}</div>`,
      footer: `<button class="btn btn-ghost" id="mp-cancel">취소</button>`,
      bind: { '#mp-cancel': () => Modal.close() },
    });
    setTimeout(() => {
      const searchEl = document.getElementById('mp-search');
      const listEl = document.getElementById('mp-list');
      searchEl?.addEventListener('input', () => {
        const q = searchEl.value.trim().toLowerCase();
        const filtered = q
          ? meetings.filter(
              m =>
                (m.title || '').toLowerCase().includes(q) ||
                (m.customer_name || '').toLowerCase().includes(q)
            )
          : meetings;
        listEl.innerHTML = rowsHtml(filtered);
      });
      listEl?.addEventListener('click', async e => {
        const item = e.target.closest('.mp-item');
        if (!item) return;
        const mid = parseInt(item.dataset.mid, 10);
        try {
          await API.meetings.linkCalendar(mid, eventId);
          Toast.success?.('회의록이 연결되었습니다');
          await _reopenEvent(eventId);
        } catch (err) {
          Toast.error?.('연결 실패: ' + (err.message || err));
        }
      });
    }, 0);
  }

  // 연결된 회의록 제목을 비동기 로드해 링크 텍스트에 채움
  async function _populateLinkedMeeting(desc) {
    const m = (desc || '').match(/\[회의록 상세보기\]\s*meeting:(\d+)/);
    if (!m) return;
    const titleEl = document.getElementById('cal-linked-meeting-title');
    if (!titleEl) return;
    try {
      const r = await API.meetings.get(parseInt(m[1], 10));
      const t = (r.data || r)?.title;
      if (t) titleEl.textContent = t;
    } catch (_) {
      /* 실패 시 기본 라벨 유지 */
    }
  }

  function wireAlldayToggle() {
    const chk = document.getElementById('cal-allday');
    if (!chk) return;
    // 종일 체크 시 시간 드랍박스(.cal-time) 숨김 — 날짜만 사용
    const toggle = () => {
      document.querySelectorAll('#cal-datetime-group .cal-time').forEach(el => {
        el.style.display = chk.checked ? 'none' : '';
      });
    };
    toggle();
    chk.addEventListener('change', toggle);
  }

  function collectForm() {
    const allDay = document.getElementById('cal-allday').checked;
    const sd = document.getElementById('cal-start-date').value;
    const ed = document.getElementById('cal-end-date').value || sd;
    const st = document.getElementById('cal-start-time')?.value || '00:00';
    const et = document.getElementById('cal-end-time')?.value || '00:00';
    const start = allDay ? sd : sd ? `${sd}T${st}` : '';
    const end = allDay ? ed : ed ? `${ed}T${et}` : '';
    return {
      title: document.getElementById('cal-title').value.trim(),
      event_type: document.getElementById('cal-event-type').value,
      activity_purpose: document.getElementById('cal-purpose')?.value || null,
      companion_id: document.getElementById('cal-companion')?.value || null,
      status: document.getElementById('cal-status-toggle')?.dataset.status || 'planned',
      start_datetime: start,
      end_datetime: end || null,
      all_day: allDay ? 1 : 0,
      description: (() => {
        const base = document.getElementById('cal-description').value.trim();
        const mid = document.getElementById('cal-meeting-ref')?.value;
        if (mid && !/\bmeeting:\d+/.test(base)) {
          const suffix = `[회의록 상세보기] meeting:${mid}`;
          return base ? `${base}\n\n${suffix}` : suffix;
        }
        return base;
      })(),
      completion_note: document.getElementById('cal-completion-note').value.trim(),
      customer_name: document.getElementById('cal-customer').value.trim(),
      customer_id: document.getElementById('cal-customer-id')?.value || null, // Combobox 자동완성 선택 시
      lead_id: document.getElementById('cal-lead-id').value || null,
      assigned_to: document.getElementById('cal-assigned-to').value || null,
      // 색상 = 유형/상태 자동 산출(완료=회색) — 색상 구분 필드 제거에 따라 내부 계산
      color: (() => {
        const type = document.getElementById('cal-event-type').value;
        const completed =
          document.getElementById('cal-status-toggle')?.dataset.status === 'completed';
        return completed ? '#9e9e9e' : TYPE_COLORS[type] || '#1a73e8';
      })(),
    };
  }

  // 종료일이 시작일보다 앞서면 에러 메시지 반환(없으면 null)
  function _dateRangeError(data) {
    if (!data.start_datetime || !data.end_datetime) return null;
    const s = new Date(data.start_datetime.replace(' ', 'T'));
    const e = new Date(data.end_datetime.replace(' ', 'T'));
    if (isNaN(s.getTime()) || isNaN(e.getTime())) return null;
    return e < s ? '종료일이 시작일보다 앞설 수 없습니다. 날짜를 다시 선택해주세요.' : null;
  }

  // ─── 고객사 Combobox + 영업기회 자동 필터 통합 ───────────
  // 사이드이펙 방지:
  //  - 기존 input/select 유지 (Combobox 가 input wrap 만 함)
  //  - Combobox 미사용 시 (모듈 로드 실패) 기존 자유 입력 동작 그대로
  //  - 선택 안 한 경우 customer_name 자유 텍스트로 저장됨
  function _attachCustomerCombobox(selectedCustomerId, initialLeadId) {
    const input = document.getElementById('cal-customer');
    if (!input) {
      console.warn('[calendar] cal-customer input not found');
      return null;
    }
    if (typeof Combobox === 'undefined') {
      console.warn(
        '[calendar] Combobox 컴포넌트 로드 실패 — /js/components/combobox.js 가 캐시되지 않았을 수 있음. Ctrl+Shift+R 강제 새로고침 필요.'
      );
      return null;
    }

    // hidden field — customer_id 보관 (기존 데이터 호환 위해 옵션)
    let hiddenIdInput = document.getElementById('cal-customer-id');
    if (!hiddenIdInput) {
      hiddenIdInput = document.createElement('input');
      hiddenIdInput.type = 'hidden';
      hiddenIdInput.id = 'cal-customer-id';
      input.parentNode.appendChild(hiddenIdInput);
    }
    if (selectedCustomerId) hiddenIdInput.value = selectedCustomerId;

    // 영업기회 콤보박스를 고객사로 필터링하는 헬퍼
    // (select → input + Combobox 로 바뀜 — _leadFilterCustomerId 만 업데이트)
    const refreshLeadOptions = customerId => {
      _leadFilterCustomerId = customerId || null;
      const leadInput = document.getElementById('cal-lead-input');
      const leadHidden = document.getElementById('cal-lead-id');
      if (!leadInput || !leadHidden) return;
      // 현재 선택된 lead 가 새 customer 와 다르면 자동 해제
      if (leadHidden.value && customerId) {
        const currentLead = leads.find(l => String(l.id) === String(leadHidden.value));
        if (currentLead && String(currentLead.customer_id) !== String(customerId)) {
          leadInput.value = '';
          leadHidden.value = '';
          leadInput.dispatchEvent(new Event('change'));
        }
      }
    };

    // 초기 lead_id 가 있으면 그것의 customer_id 로 필터링
    if (initialLeadId && !selectedCustomerId) {
      const initLead = leads.find(l => String(l.id) === String(initialLeadId));
      if (initLead?.customer_id) {
        hiddenIdInput.value = initLead.customer_id;
        refreshLeadOptions(initLead.customer_id);
      }
    } else if (selectedCustomerId) {
      refreshLeadOptions(selectedCustomerId);
    } else {
      // 신규 모달: 필터 초기화
      _leadFilterCustomerId = null;
    }

    return Combobox.attach({
      inputEl: input,
      fetchFn: async q => {
        try {
          const r = await API.customers.autocomplete(q, 10);
          return r.data || [];
        } catch (_) {
          return [];
        }
      },
      renderItem: (item, q, { highlightMatch }) => {
        const meta = [];
        if (item.industry) meta.push(esc(item.industry));
        if (item.region) meta.push(esc(item.region));
        if (item.active_deals_count > 0)
          meta.push(
            `<span style="color:var(--oci-red);font-weight:600">진행 ${item.active_deals_count}건</span>`
          );
        const myBadge = item.is_my_customer
          ? `<span style="font-size:9px;background:var(--oci-red-light);color:var(--oci-red);padding:1px 5px;border-radius:3px;font-weight:600;margin-left:4px">본인담당</span>`
          : '';
        return `
          <div class="combobox-item-content">
            <div class="combobox-item-title">🏢 ${highlightMatch(item.name, q)}${myBadge}</div>
            ${meta.length ? `<div class="combobox-item-meta">${meta.join(' · ')}</div>` : ''}
          </div>
        `;
      },
      onSelect: item => {
        hiddenIdInput.value = item.id;
        refreshLeadOptions(item.id);
      },
      onCustomCreate: query => {
        // 자유 입력 유지 — 신규 등록은 별도 (가벼운 일정이라 강제 안 함)
        // 사용자가 입력한 텍스트 그대로 저장 (customer_id NULL)
        input.value = query;
        hiddenIdInput.value = '';
        refreshLeadOptions(null);
        Toast.warn?.(`"${query}" — 신규 고객사로 입력됨 (등록은 고객사 메뉴에서)`);
      },
      minChars: 2,
      debounceMs: 250,
      allowCustom: true,
      customLabel: '+ "X" 로 자유 입력 (신규 고객사)',
    });
  }

  // ─── 영업기회 Combobox (Step 1) ────────────────────────
  // <select> 대신 input + hidden id + Combobox 로 교체
  // 사이드이펙 방지:
  //  - hidden #cal-lead-id 의 .value 인터페이스 유지 (collectForm 등 호환)
  //  - Combobox 미로드 시 일반 input 으로 동작 (lead_id 는 빈값 유지)
  //  - leads 메모리 데이터를 클라이언트 사이드 필터 (백엔드 변경 없음)
  function _attachLeadCombobox() {
    const input = document.getElementById('cal-lead-input');
    const hiddenId = document.getElementById('cal-lead-id');
    if (!input || !hiddenId) return null;
    if (typeof Combobox === 'undefined') {
      console.warn('[calendar] Combobox 로드 실패 — 영업기회 자동완성 비활성');
      return null;
    }

    // 사용자가 input 을 직접 비우면 hidden id 도 초기화 (선택 해제 효과)
    input.addEventListener('input', () => {
      if (!input.value.trim()) {
        hiddenId.value = '';
        // 활동이력 동기화 UI 토글을 위해 change 트리거
        input.dispatchEvent(new Event('change'));
      }
    });

    return Combobox.attach({
      inputEl: input,
      fetchFn: q => {
        const ql = (q || '').toLowerCase();
        const filtered = _leadFilterCustomerId
          ? leads.filter(l => String(l.customer_id) === String(_leadFilterCustomerId))
          : leads;
        return filtered
          .filter(
            l =>
              (l.customer_name || '').toLowerCase().includes(ql) ||
              (l.project_name || '').toLowerCase().includes(ql)
          )
          .slice(0, 10);
      },
      renderItem: (item, q, { highlightMatch }) => {
        const title = `${highlightMatch(item.customer_name || '', q)}${item.project_name ? ' - ' + highlightMatch(item.project_name, q) : ''}`;
        const meta = [];
        if (item.stage) meta.push(esc(item.stage));
        if (item.amount) meta.push('₩' + Number(item.amount).toLocaleString());
        return `
          <div class="combobox-item-content">
            <div class="combobox-item-title">💼 ${title}</div>
            ${meta.length ? `<div class="combobox-item-meta">${meta.join(' · ')}</div>` : ''}
          </div>
        `;
      },
      onSelect: item => {
        input.value = `${item.customer_name || ''}${item.project_name ? ' - ' + item.project_name : ''}`;
        hiddenId.value = item.id;
        // 활동이력 토글을 위해 change 이벤트 발생
        input.dispatchEvent(new Event('change'));
      },
      minChars: 1,
      debounceMs: 100,
      allowCustom: false,
    });
  }

  // ─── 제목 Combobox (Step 2) ────────────────────────────
  // 두 가지 추천:
  //  1) 📝 과거 이벤트 제목 (use_count + 최근 사용)
  //  2) 🏢 고객사 + 동사 템플릿 (매칭된 첫 번째 고객사의 5개 동사)
  // 선택 시 customer_name/customer_id/lead_id 도 함께 자동 채움 (Step 3 미리)
  function _attachTitleCombobox() {
    const input = document.getElementById('cal-title');
    if (!input || typeof Combobox === 'undefined') return null;

    // 다른 필드 helper — Step 3 에서 본격 확장
    const fillCustomer = (customerId, customerName) => {
      const cInput = document.getElementById('cal-customer');
      const cHidden = document.getElementById('cal-customer-id');
      if (cInput && customerName) cInput.value = customerName;
      if (cHidden) cHidden.value = customerId || '';
      _leadFilterCustomerId = customerId || null;
    };
    const fillLead = leadId => {
      const leadInput = document.getElementById('cal-lead-input');
      const leadHidden = document.getElementById('cal-lead-id');
      if (!leadInput || !leadHidden || !leadId) return;
      const l = leads.find(x => String(x.id) === String(leadId));
      if (!l) return;
      leadInput.value = `${l.customer_name || ''}${l.project_name ? ' - ' + l.project_name : ''}`;
      leadHidden.value = l.id;
      leadInput.dispatchEvent(new Event('change'));
    };

    return Combobox.attach({
      inputEl: input,
      fetchFn: async q => {
        try {
          const r = await API.calendar.titleSuggestions(q, 8);
          return r.data || [];
        } catch (_) {
          return [];
        }
      },
      renderItem: (item, q, { highlightMatch }) => {
        if (item.type === 'history') {
          const dateStr = item.last_used_at
            ? new Date(item.last_used_at).toLocaleDateString('ko-KR', {
                month: 'numeric',
                day: 'numeric',
              })
            : '';
          const useBadge = item.use_count > 1 ? `${item.use_count}회` : '';
          const metaParts = [];
          if (item.customer_name) metaParts.push(`🏢 ${esc(item.customer_name)}`);
          if (useBadge) metaParts.push(useBadge);
          if (dateStr) metaParts.push(dateStr);
          return `
            <div class="combobox-item-content">
              <div class="combobox-item-title">📝 ${highlightMatch(item.title, q)}</div>
              ${metaParts.length ? `<div class="combobox-item-meta">${metaParts.join(' · ')}</div>` : ''}
            </div>
          `;
        }
        // type === 'template'
        const dealMeta =
          item.active_deals_count > 0
            ? `<span style="color:var(--oci-red);font-weight:600">진행 ${item.active_deals_count}건</span>`
            : '';
        return `
          <div class="combobox-item-content">
            <div class="combobox-item-title">🏢 ${highlightMatch(item.customer_name || '', q)} <span style="color:var(--text-3);font-weight:400">+ ${esc(item.verb)}</span></div>
            <div class="combobox-item-meta">→ "${esc(item.generated_title)}" 자동 입력 ${dealMeta ? '· ' + dealMeta : ''}</div>
          </div>
        `;
      },
      onSelect: item => {
        if (item.type === 'history') {
          input.value = item.title;
          // 고객사 자동 채움 (customer_name 기반)
          // customer_id 는 calendar_events 에 없으므로 leads 메모리에서 lead_id 로 lookup
          if (item.lead_id) {
            const l = leads.find(x => String(x.id) === String(item.lead_id));
            if (l) fillCustomer(l.customer_id, l.customer_name || item.customer_name);
            fillLead(item.lead_id);
          } else if (item.customer_name) {
            // lead 없는 경우 customer_name 만
            fillCustomer(null, item.customer_name);
          }
        } else if (item.type === 'template') {
          input.value = item.generated_title;
          fillCustomer(item.customer_id, item.customer_name);
          // 영업기회는 자동 필터링만 — 사용자가 명시적으로 선택해야 함
        }
      },
      minChars: 2,
      debounceMs: 250,
      allowCustom: true,
      customLabel: '+ "X" 그대로 사용',
    });
  }

  function openCreateModal(defaults = {}) {
    Modal.open({
      title: '새 일정 등록',
      width: 600,
      body:
        buildEventForm(defaults) +
        `
        <div class="form-row" id="cal-act-sync-row" style="align-items:center;gap:8px;margin-top:4px;display:none">
          <label class="form-label" style="margin:0">활동 이력 자동 등록</label>
          <input type="checkbox" id="cal-act-sync-cb" checked style="width:16px;height:16px;cursor:pointer">
          <span style="font-size:11px;color:var(--text-3)">캘린더 저장 시 영업 활동에도 동시 기록</span>
        </div>`,
      footer: `<button class="btn btn-ghost" id="cal-create-cancel-btn">취소</button>
               <button class="btn btn-primary" id="cal-save-btn">저장</button>`,
      bind: { '#cal-create-cancel-btn': () => Modal.close() },
    });
    wireAlldayToggle();
    wireStatusToggle();
    wireDetailNav();

    // 고객사 자동완성 + 영업기회 자동 필터링 활성화
    _attachCustomerCombobox(defaults.customer_id || null, defaults.lead_id || null);
    // 영업기회 콤보박스 활성화
    _attachLeadCombobox();
    wireCustomerContact();
    // 제목 자동완성 (Step 2) — 과거 이벤트 + 고객사+동사 템플릿
    _attachTitleCombobox();

    // lead 선택 시 활동 이력 동기화 옵션 표시
    const leadInput = document.getElementById('cal-lead-input');
    const leadHidden = document.getElementById('cal-lead-id');
    const actSyncRow = document.getElementById('cal-act-sync-row');
    if (leadInput && leadHidden && actSyncRow) {
      const toggleActSync = () => {
        actSyncRow.style.display = leadHidden.value ? '' : 'none';
      };
      toggleActSync();
      // input change 이벤트는 onSelect/사용자 직접 비움 시 발생 (위 _attachLeadCombobox 에서 dispatch)
      leadInput.addEventListener('change', toggleActSync);
    }

    document.getElementById('cal-save-btn').addEventListener('click', async () => {
      const data = collectForm();
      if (!data.title) {
        Toast.error('제목을 입력하세요');
        return;
      }
      if (!data.start_datetime) {
        Toast.error('시작 일시를 입력하세요');
        return;
      }
      const dErr = _dateRangeError(data);
      if (dErr) {
        Toast.error(dErr);
        return;
      }
      try {
        // ① 캘린더 이벤트 생성
        const calResult = await API.post('/calendar/events', data);
        const calId = calResult.id;

        // ② 활동 이력 자동 등록 (lead 연결 + 체크박스 활성 시)
        const syncAct = document.getElementById('cal-act-sync-cb')?.checked;
        if (syncAct && data.lead_id && calId && data.start_datetime) {
          const evtToAct = {
            미팅: 'meeting',
            영업방문: 'site_visit',
            제안: 'proposal',
            입찰: 'bidding',
            내부: 'note',
            기타: 'note',
          };
          try {
            await API.activities.create({
              lead_id: data.lead_id,
              activity_type: evtToAct[data.event_type] || '기타',
              title: data.title,
              content: data.description || null,
              performed_by: data.assigned_to || null,
              activity_date: data.start_datetime,
              calendar_event_id: calId,
            });
          } catch (actErr) {
            console.warn('활동 이력 자동 등록 실패:', actErr);
          }
        }

        Toast.success(
          syncAct && data.lead_id ? '일정 등록 + 활동 이력 기록 완료' : '일정이 등록되었습니다'
        );
        Modal.close();
        calendar?.refetchEvents();
      } catch (_) {
        /* API error handled by Toast elsewhere */
      }
    });
  }

  function openEditModal(eventData) {
    Modal.open({
      title: '일정 수정',
      width: 600,
      body: buildEventForm(eventData),
      footer: `<button class="btn btn-ghost text-danger" id="cal-edit-del-btn">삭제</button>
               <button class="btn btn-ghost" id="cal-edit-cancel-btn">취소</button>
               <button class="btn btn-primary" id="cal-update-btn">저장</button>`,
      bind: { '#cal-edit-cancel-btn': () => Modal.close() },
    });
    document.getElementById('cal-edit-del-btn')?.addEventListener('click', () => {
      Modal.confirm(`"${eventData.title}" 일정을 삭제하시겠습니까?`, async () => {
        await API.del(`/calendar/events/${eventData.id}`);
        Toast.success('일정이 삭제되었습니다');
        Modal.close();
        calendar?.refetchEvents();
      });
    });
    wireAlldayToggle();
    wireStatusToggle();
    wireDetailNav();
    _populateLinkedMeeting(eventData.description || '');
    // 고객사 자동완성 + 영업기회 자동 필터링 (수정 모달도 동일)
    _attachCustomerCombobox(eventData.customer_id || null, eventData.lead_id || null);
    _attachLeadCombobox();
    wireCustomerContact();
    // 제목 자동완성 (Step 2)
    _attachTitleCombobox();
    document.getElementById('cal-update-btn').addEventListener('click', async () => {
      const data = collectForm();
      if (!data.title) {
        Toast.error('제목을 입력하세요');
        return;
      }
      const dErr = _dateRangeError(data);
      if (dErr) {
        Toast.error(dErr);
        return;
      }
      try {
        await API.put(`/calendar/events/${eventData.id}`, data);
        Toast.success('일정이 수정되었습니다');
        Modal.close();
        calendar?.refetchEvents();
      } catch (_) {
        /* API error handled by Toast elsewhere */
      }
    });
  }

  function openDetailModal(ep) {
    const dotStyle = `display:inline-block;width:12px;height:12px;border-radius:50%;background:${esc(ep.color || TYPE_COLORS[ep.event_type] || '#ccc')};margin-right:8px;vertical-align:middle`;
    const startStr = ep.all_day
      ? Fmt.date(ep.start_datetime)
      : toLocalDT(ep.start_datetime).replace('T', ' ');
    const endStr = ep.end_datetime
      ? ep.all_day
        ? Fmt.date(ep.end_datetime)
        : toLocalDT(ep.end_datetime).replace('T', ' ')
      : '-';
    const isDone = ep.status === 'completed';
    // 상태 토글(스위치) — 클릭 시 즉시 저장(수정 모달 불필요)
    const statusToggle = `
      <button type="button" id="cal-status-toggle" class="cal-toggle${isDone ? ' on' : ''}"
              role="switch" aria-checked="${isDone}" aria-label="완료 상태 토글">
        <span class="cal-toggle-text">${isDone ? '완료' : '계획'}</span>
        <span class="cal-toggle-track"><span class="cal-toggle-knob"></span></span>
      </button>`;
    // 완료 메모 — 완료 시 인라인 입력(포커스 해제 시 저장)
    const completionBlock = `
      <div id="cal-completion-block" style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border)${isDone ? '' : ';display:none'}">
        <div style="font-size:12px;font-weight:600;color:#0F7A3F;margin-bottom:8px">✓ 완료 내용 <span style="font-weight:400;color:var(--text-3)">· 작성 후 다른 곳 클릭 시 저장</span></div>
        <textarea id="cal-completion-note" class="form-input" rows="3" placeholder="미팅 결과·후속 액션을 입력하세요 (예: Hf 전구체 양산 승인, 7월 PO 예정)" style="width:100%;resize:vertical">${esc(ep.completion_note || '')}</textarea>
      </div>`;
    const descBlock = ep.description
      ? (() => {
          const meetingMatch = ep.description.match(/\[회의록 상세보기\]\s*meeting:(\d+)/);
          const cleanDesc = ep.description
            .replace(/\n?\[회의록 상세보기\]\s*meeting:\d+/, '')
            .trim();
          const meetingLink = meetingMatch
            ? `<div style="margin-top:10px"><button class="btn btn-ghost btn-sm" id="cal-meeting-detail-btn" style="color:#1a73e8;border-color:#1a73e8" data-meeting-id="${meetingMatch[1]}">📋 회의록 상세보기</button></div>`
            : '';
          return `
        <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border)">
          <div style="font-size:12px;font-weight:600;color:var(--text-3);margin-bottom:8px">설명 / 메모</div>
          <div style="font-size:13px;line-height:1.75;color:var(--text-1);white-space:pre-wrap;
                      background:var(--bg-2);padding:12px 14px;border-radius:8px;
                      max-height:320px;overflow-y:auto;word-break:break-word">${esc(cleanDesc)}</div>
          ${meetingLink}
        </div>`;
        })()
      : '';

    // ── 연결된 활동 이력 블록 (양방향성) ─────────────────────
    const ACTIVITY_ICON_MAP = {
      meeting: '🤝',
      call: '📞',
      email: '✉',
      site_visit: '🏗',
      proposal: '📄',
      bidding: '📋',
      contract: '✍',
      note: '📝',
    };
    const linkedActivityBlock = ep.linked_activity_id
      ? (() => {
          const icon = ACTIVITY_ICON_MAP[ep.linked_activity_type] || '●';
          const label = ep.linked_activity_title || ep.linked_activity_type || '활동';
          const performer = ep.linked_activity_performer
            ? ` · ${esc(ep.linked_activity_performer)}`
            : '';
          const leadClickAttr = ep.lead_id
            ? `id="cal-go-lead-btn" data-lead-id="${ep.lead_id}" style="cursor:pointer"`
            : '';
          return `
        <div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--border)">
          <div style="font-size:12px;font-weight:600;color:var(--text-3);margin-bottom:8px">🔗 연결된 활동 이력</div>
          <div style="display:flex;align-items:center;gap:10px;padding:10px 12px;
                      background:var(--bg-2);border-radius:8px"
               ${leadClickAttr}>
            <span style="font-size:18px">${icon}</span>
            <div style="flex:1;min-width:0">
              <div style="font-size:13px;font-weight:500;color:var(--text-1)">${esc(label)}</div>
              <div style="font-size:11px;color:var(--text-3);margin-top:2px">${esc(ep.linked_activity_type || '')}${performer}</div>
            </div>
            ${ep.lead_id ? `<span style="font-size:11px;color:#1a73e8;white-space:nowrap">리드 상세 →</span>` : ''}
          </div>
        </div>`;
        })()
      : '';

    Modal.open({
      title: `<span style="${dotStyle}"></span>${esc(ep.title)}`,
      width: 560,
      body: `
        <div class="kv-grid">
          <div class="kv-row"><span class="kv-key">상태</span><span class="kv-val">${statusToggle}</span></div>
          <div class="kv-row"><span class="kv-key">유형</span><span class="kv-val">${esc(ep.event_type || '-')}</span></div>
          <div class="kv-row"><span class="kv-key">시작</span><span class="kv-val">${esc(startStr)}</span></div>
          <div class="kv-row"><span class="kv-key">종료</span><span class="kv-val">${esc(endStr)}</span></div>
          <div class="kv-row"><span class="kv-key">고객사</span><span class="kv-val">${esc(ep.customer_name || '-')}</span></div>
          <div class="kv-row"><span class="kv-key">담당자</span><span class="kv-val">${esc(ep.assignee_name || '-')}</span></div>
        </div>
        ${completionBlock}
        ${descBlock}
        ${linkedActivityBlock}`,
      footer: `
        <button class="btn btn-ghost text-danger" id="cal-del-btn">삭제</button>
        <button class="btn btn-ghost" id="cal-detail-close-btn">닫기</button>
        <button class="btn btn-primary" id="cal-edit-btn">수정</button>`,
      bind: { '#cal-detail-close-btn': () => Modal.close() },
    });
    // 상태 토글 — 클릭 시 즉시 저장(계획 ⇄ 완료), 완료 시 완료 메모 노출
    const toggleBtn = document.getElementById('cal-status-toggle');
    toggleBtn?.addEventListener('click', async () => {
      if (toggleBtn.dataset.busy) return; // 빠른 연속 클릭 레이스 방지
      toggleBtn.dataset.busy = '1';
      const newStatus = ep.status === 'completed' ? 'planned' : 'completed';
      try {
        await API.put(`/calendar/events/${ep.id}`, { status: newStatus });
        ep.status = newStatus;
        const done = newStatus === 'completed';
        toggleBtn.classList.toggle('on', done);
        toggleBtn.setAttribute('aria-checked', String(done));
        toggleBtn.querySelector('.cal-toggle-text').textContent = done ? '완료' : '계획';
        const cb = document.getElementById('cal-completion-block');
        if (cb) cb.style.display = done ? '' : 'none';
        if (done) setTimeout(() => document.getElementById('cal-completion-note')?.focus(), 60);
        Toast.success(done ? '완료로 변경되었습니다' : '계획으로 변경되었습니다');
        calendar?.refetchEvents();
      } catch (e) {
        Toast.error('상태 변경 실패: ' + (e.message || e));
      } finally {
        delete toggleBtn.dataset.busy;
      }
    });
    // 완료 메모 — 포커스 해제 시 변경분만 저장
    const noteEl = document.getElementById('cal-completion-note');
    noteEl?.addEventListener('blur', async () => {
      const val = noteEl.value.trim();
      if (val === (ep.completion_note || '').trim()) return;
      try {
        await API.put(`/calendar/events/${ep.id}`, { completion_note: val });
        ep.completion_note = val;
        Toast.success('완료 내용이 저장되었습니다');
      } catch (e) {
        Toast.error('완료 내용 저장 실패: ' + (e.message || e));
      }
    });
    document.getElementById('cal-edit-btn').addEventListener('click', () => {
      Modal.close();
      setTimeout(() => openEditModal(ep), 80);
    });
    document.getElementById('cal-del-btn').addEventListener('click', () => {
      Modal.confirm(`"${ep.title}" 일정을 삭제하시겠습니까?`, async () => {
        await API.del(`/calendar/events/${ep.id}`);
        Toast.success('일정이 삭제되었습니다');
        Modal.close();
        calendar?.refetchEvents();
      });
    });
    // meeting detail link inside modal body
    document.getElementById('cal-meeting-detail-btn')?.addEventListener('click', () => {
      const mid = document.getElementById('cal-meeting-detail-btn').dataset.meetingId;
      Modal.close();
      App.navigate('meeting-list');
      setTimeout(() => MeetingListPage.showDetail(parseInt(mid)), 400);
    });
    // go-to-lead link inside modal body
    document.getElementById('cal-go-lead-btn')?.addEventListener('click', () => {
      const lid = document.getElementById('cal-go-lead-btn').dataset.leadId;
      Modal.close();
      App.openLeadDetail(parseInt(lid));
    });
  }

  // 데이터 부족 시 자동 시드
  async function ensureSeedData() {
    try {
      const r = await API.get('/calendar/events?start=2026-01-01&end=2026-04-30');
      const count = (r.data || []).length;
      if (count < 100) {
        Toast.info('영업 활동 데이터를 생성하는 중입니다...');
        const seedRes = await API.post('/calendar/seed-massive', {});
        if (seedRes.success) {
          Toast.success(`${seedRes.seeded}개 영업활동이 생성되었습니다`);
        }
      }
    } catch (err) {
      console.error('Seed error:', err);
    }
  }

  async function render() {
    const container = document.getElementById('content');
    container.innerHTML = `
      <div class="cal-page">
        <div class="cal-toolbar">
          <button class="cal-today-btn" id="cal-today">오늘</button>
          <div class="cal-nav-group">
            <button class="cal-arrow-btn" id="cal-prev" title="이전">‹</button>
            <button class="cal-arrow-btn" id="cal-next" title="다음">›</button>
          </div>
          <span id="cal-title-label" class="cal-title"></span>

          <select class="cal-team-filter" id="cal-team-filter">
            ${teamFilterOptions()}
          </select>

          <div class="cal-view-group">
            <button class="cal-view-btn active" data-cal-view="dayGridMonth">월</button>
            <button class="cal-view-btn" data-cal-view="timeGridWeek">주</button>
            <button class="cal-view-btn" data-cal-view="timeGridDay">일</button>
            <button class="cal-view-btn" data-cal-view="listWeek">목록</button>
          </div>

          <button class="cal-add-btn" id="cal-add-btn">+ 일정 만들기</button>
          <button class="btn btn-ghost btn-sm" id="cal-autolink-btn" title="리드가 연결된 과거 활동 이력을 캘린더 일정과 자동 매칭합니다"
                  style="font-size:12px;white-space:nowrap">🔗 과거 활동 연결</button>
        </div>
        <div class="cal-legend">
          <span class="cal-legend-label">활동유형</span>
          ${EVENT_TYPES.map(
            t =>
              `<span class="cal-legend-item"><i class="cal-legend-dot" style="background:${TYPE_COLORS[t]}"></i>${t}</span>`
          ).join('')}
          <span class="cal-legend-divider"></span>
          <span class="cal-legend-item"><i class="cal-legend-dot" style="background:#9e9e9e"></i>완료(회색)</span>
          <span class="cal-legend-item cal-legend-mark">● 계획 · ✓ 완료</span>
        </div>
        <div class="cal-wrap">
          <div id="cal-calendar"></div>
        </div>
      </div>`;

    await fetchLeads();
    await ensureSeedData();

    if (typeof FullCalendar === 'undefined') {
      document.getElementById('cal-calendar').innerHTML =
        '<div style="padding:40px;text-align:center;color:#d93025">FullCalendar 라이브러리 로드 실패. 페이지를 새로고침하세요.</div>';
      return;
    }

    calendar = new FullCalendar.Calendar(document.getElementById('cal-calendar'), {
      locale: 'ko',
      initialView: 'dayGridMonth',
      initialDate: new Date().toISOString().slice(0, 10), // 오늘 날짜 기준 현월 표시
      headerToolbar: false,
      height: '100%',
      events: fetchEvents,
      eventDisplay: 'block', // 점(dot) 대신 색깔 막대로 강제 렌더링 (월간뷰 핵심)
      displayEventTime: true,
      eventTextColor: '#fff',
      editable: true,
      selectable: true,
      dayMaxEvents: 3,
      moreLinkText: n => `+${n}건 더보기`,
      // 한국 로케일이 "1일", "2일"로 표시하는 것을 숫자만으로 변경
      dayCellContent(arg) {
        return { html: `<span class="cal-day-num">${arg.date.getDate()}</span>` };
      },
      nowIndicator: true,
      firstDay: 0, // 일요일 시작 (Google Calendar 기본)
      dayHeaderFormat: { weekday: 'short' },
      eventTimeFormat: { hour: '2-digit', minute: '2-digit', hour12: false },
      slotLabelFormat: { hour: '2-digit', minute: '2-digit', hour12: false },
      eventClick(info) {
        // 계획된 영업활동 클릭 → 편집 모달 직행(상태 토글·완료 내용 통합, 상세→수정 2단계 제거)
        openEditModal(info.event.extendedProps);
      },
      dateClick(info) {
        if (info.allDay) {
          openCreateModal({ _startDate: info.dateStr, _endDate: info.dateStr, all_day: true });
        } else {
          const end = new Date(new Date(info.dateStr).getTime() + 3600000);
          openCreateModal({ _start: toLocalDT(info.dateStr), _end: toLocalDT(end.toISOString()) });
        }
      },
      eventDrop(info) {
        const e = info.event;
        API.put(`/calendar/events/${e.extendedProps.id}`, {
          ...e.extendedProps,
          start_datetime: e.startStr.slice(0, 19).replace('T', ' '),
          end_datetime: (e.endStr || e.startStr).slice(0, 19).replace('T', ' '),
          all_day: e.allDay ? 1 : 0,
        }).catch(() => info.revert());
      },
      eventResize(info) {
        const e = info.event;
        API.put(`/calendar/events/${e.extendedProps.id}`, {
          ...e.extendedProps,
          start_datetime: e.startStr.slice(0, 19).replace('T', ' '),
          end_datetime: (e.endStr || e.startStr).slice(0, 19).replace('T', ' '),
          all_day: e.allDay ? 1 : 0,
        }).catch(() => info.revert());
      },
      datesSet() {
        const el = document.getElementById('cal-title-label');
        if (el && calendar) el.textContent = calendar.view.title;
      },
    });

    calendar.render();

    const titleEl = document.getElementById('cal-title-label');
    if (titleEl) titleEl.textContent = calendar.view.title;

    document.querySelectorAll('[data-cal-view]').forEach(btn => {
      btn.addEventListener('click', () => {
        calendar.changeView(btn.dataset.calView);
        document
          .querySelectorAll('[data-cal-view]')
          .forEach(b => b.classList.toggle('active', b === btn));
        if (titleEl) titleEl.textContent = calendar.view.title;
      });
    });

    document.getElementById('cal-prev').addEventListener('click', () => {
      calendar.prev();
    });
    document.getElementById('cal-today').addEventListener('click', () => {
      calendar.today();
    });
    document.getElementById('cal-next').addEventListener('click', () => {
      calendar.next();
    });

    document.getElementById('cal-team-filter').addEventListener('change', e => {
      currentFilter = e.target.value;
      calendar.refetchEvents();
    });
    document.getElementById('cal-add-btn').addEventListener('click', () => openCreateModal({}));

    // 과거 활동 자동 연결
    document.getElementById('cal-autolink-btn').addEventListener('click', async () => {
      const btn = document.getElementById('cal-autolink-btn');
      if (btn) {
        btn.disabled = true;
        btn.textContent = '연결 중...';
      }
      try {
        const result = await API.post('/activities/auto-link', {});
        Toast.success(
          `자동 연결 완료 — 기존이벤트 연결 ${result.matched}건 / 신규생성 ${result.created}건 / 건너뜀 ${result.skipped}건 (전체 ${result.total}건)`
        );
        calendar?.refetchEvents();
      } catch {
        Toast.error('자동 연결 중 오류가 발생했습니다');
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = '🔗 과거 활동 연결';
        }
      }
    });

    // 윈도우 리사이즈 시 캘린더 재계산
    setTimeout(() => calendar.updateSize(), 100);
  }

  // 활동이력에서 호출: 특정 이벤트 날짜로 이동 후 이벤트 상세 팝업
  function openEventById(eventId, dateStr) {
    if (!calendar) return;
    // 날짜로 이동
    if (dateStr) {
      try {
        calendar.gotoDate(dateStr);
      } catch (_) {}
    }
    // FullCalendar에서 해당 이벤트 찾아 클릭 처리
    setTimeout(() => {
      const fcEvent = calendar.getEventById(String(eventId));
      if (fcEvent) {
        // extendedProps로 상세 모달 오픈 (detail view)
        openDetailModal(fcEvent.extendedProps);
      } else {
        // 이벤트가 현재 뷰에 없으면 API에서 직접 조회
        API.get(`/calendar/events/${eventId}`)
          .then(r => {
            if (r.success && r.data) openDetailModal(r.data);
          })
          .catch(() => Toast.info('캘린더로 이동했습니다'));
      }
    }, 300);
  }

  return { render, openEventById };
})();

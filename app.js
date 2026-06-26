const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_WORK_BRIDGE_DAYS = 3;
const MAX_SCENARIOS = 8;

const form = document.querySelector("#optimizer-form");
const birthDateInput = document.querySelector("#birth-date");
const pentecostOffInput = document.querySelector("#pentecost-off");
const results = document.querySelector("#results");

birthDateInput.value = getInitialBirthDateValue();
syncBirthDateToURL(birthDateInput.value);
birthDateInput.addEventListener("change", () => {
  syncBirthDateToURL(birthDateInput.value);
  form.dispatchEvent(new Event("submit"));
});
form.addEventListener("submit", handleSubmit);
form.dispatchEvent(new Event("submit"));

function handleSubmit(event) {
  event.preventDefault();

  const birthDate = parseISODate(birthDateInput.value);
  if (!birthDate) {
    return;
  }
  syncBirthDateToURL(birthDateInput.value);

  const options = {
    pentecostOff: pentecostOffInput.checked,
  };
  const plan = buildPlan(birthDate, options);

  renderResults(plan.scenarios);
}

function getInitialBirthDateValue() {
  const urlDate = getBirthDateFromURL();
  return urlDate || toISODate(new Date());
}

function getBirthDateFromURL() {
  if (typeof window === "undefined") {
    return "";
  }

  const params = new URLSearchParams(window.location.search);
  const birthDate = params.get("date");
  return parseISODate(birthDate) ? birthDate : "";
}

function syncBirthDateToURL(value) {
  if (typeof window === "undefined" || !parseISODate(value)) {
    return;
  }

  const url = new URL(window.location.href);
  url.searchParams.set("date", value);
  window.history.replaceState({}, "", url);
}

function buildPlan(birthDate, options) {
  const mandatoryWorkDays = addBusinessDaysPeriod(
    birthDate,
    3,
    options,
  );
  const mandatoryCalendarDays = makePeriod(
    "4 jours calendaires obligatoires",
    addDays(mandatoryWorkDays.end, 1),
    4,
    "mandatory",
  );
  const earliestOptionalStart = getEarliestOptionalStart(
    mandatoryCalendarDays.end,
    options,
  );

  const candidateScenarios = buildSplitScenarios(
    mandatoryWorkDays,
    mandatoryCalendarDays,
    earliestOptionalStart,
    options,
  );
  const referenceScenario = buildReferenceScenario(
    mandatoryWorkDays,
    mandatoryCalendarDays,
    addDays(mandatoryCalendarDays.end, 1),
    options,
  );
  const uniqueScenarios = [
    ...rankScenarios(candidateScenarios).slice(0, MAX_SCENARIOS),
    referenceScenario,
  ];

  return {
    birthDate,
    mandatoryWorkDays,
    mandatoryCalendarDays,
    earliestOptionalStart,
    scenarios: uniqueScenarios,
  };
}

function buildSplitScenarios(
  mandatoryWorkDays,
  mandatoryCalendarDays,
  earliestOptionalStart,
  options,
) {
  const scenarios = [];
  const firstStartCandidates = getFirstStartCandidates(earliestOptionalStart, options);

  for (const firstStartCandidate of firstStartCandidates) {
    const { firstStart, firstBridge } = firstStartCandidate;

    for (let firstLength = 5; firstLength <= 16; firstLength += 1) {
      const secondLength = 21 - firstLength;
      if (secondLength < 5) {
        continue;
      }

      const first = makePeriod("Bloc 1", firstStart, firstLength, "leave");
      if (first.end.getDay() === 6) {
        continue;
      }
      const afterFirst = addDays(first.end, 1);
      const secondStartCandidates = getSecondStartCandidates(afterFirst, options);

      for (const { secondStart, secondBridge } of secondStartCandidates) {
        const second = makePeriod("Bloc 2", secondStart, secondLength, "leave");
        const bridges = [firstBridge, secondBridge].filter(Boolean);

        const explanation = describeSplit(firstLength, secondLength, bridges, options);
        scenarios.push(
          makeOptionalScenario(
            `${firstLength} + ${secondLength} jours calendaires`,
            [first, second],
            mandatoryWorkDays,
            mandatoryCalendarDays,
            earliestOptionalStart,
            options,
            explanation,
            bridges,
          ),
        );
      }
    }
  }

  return scenarios;
}

function buildReferenceScenario(
  mandatoryWorkDays,
  mandatoryCalendarDays,
  earliestOptionalStart,
  options,
) {
  const leave = makePeriod("Congé paternité", earliestOptionalStart, 21, "leave");
  return {
    ...makeOptionalScenario(
      "Aucune optimisation (référence)",
      [leave],
      mandatoryWorkDays,
      mandatoryCalendarDays,
      earliestOptionalStart,
      options,
      "Les 21 jours calendaires sont pris d'un seul bloc, dès le premier jour utile.",
      [],
    ),
    isReference: true,
  };
}

function getEarliestOptionalStart(mandatoryCalendarEnd, options) {
  let start = addDays(mandatoryCalendarEnd, 1);
  while (!isBusinessDay(start, options)) {
    start = addDays(start, 1);
  }
  return start;
}

function getFirstStartCandidates(earliestOptionalStart, options) {
  const candidates = [{ firstStart: earliestOptionalStart, firstBridge: null }];

  for (let offset = 1; offset <= 10; offset += 1) {
    const firstStart = addDays(earliestOptionalStart, offset);
    const bridge = makeBridgePeriod(earliestOptionalStart, firstStart, options);
    if (isUsefulBridge(bridge)) {
      candidates.push({ firstStart, firstBridge: bridge });
    }
  }

  return dedupeCandidates(candidates, (candidate) => toISODate(candidate.firstStart));
}

function getSecondStartCandidates(afterFirst, options) {
  const candidates = [];

  for (let offset = 1; offset <= 10; offset += 1) {
    const secondStart = addDays(afterFirst, offset);
    if (secondStart.getDay() === 0) {
      continue;
    }
    const bridge = makeBridgePeriod(afterFirst, secondStart, options);
    if (isUsefulSplitBridge(bridge, options)) {
      candidates.push({ secondStart, secondBridge: bridge });
    }
  }

  return dedupeCandidates(candidates, (candidate) => toISODate(candidate.secondStart));
}

function isUsefulBridge(bridge) {
  return Boolean(
    bridge &&
      bridge.freeDays >= 2 &&
      bridge.workDays <= MAX_WORK_BRIDGE_DAYS,
  );
}

function isUsefulSplitBridge(bridge, options) {
  if (!isUsefulBridge(bridge)) {
    return false;
  }

  if (bridge.workDays === 0) {
    return true;
  }

  return isTightHolidayWeekendBridge(bridge, options);
}

function isTightHolidayWeekendBridge(bridge, options) {
  const weekdayHolidays = getWeekdayHolidaysInSpan(bridge.start, bridge.end, options);
  const weekendBlocks = getWeekendBlocksInSpan(bridge.start, bridge.end);

  return weekdayHolidays.some((holiday) =>
    weekendBlocks.some((weekend) => {
      if (compareDates(weekend.end, holiday) < 0) {
        return sameDay(bridge.start, weekend.start) && sameDay(bridge.end, holiday);
      }
      if (compareDates(holiday, weekend.start) < 0) {
        return sameDay(bridge.start, holiday) && sameDay(bridge.end, weekend.end);
      }
      return false;
    }),
  );
}

function getWeekdayHolidaysInSpan(start, end, options) {
  const holidays = [];
  for (let date = start; compareDates(date, end) <= 0; date = addDays(date, 1)) {
    if (isFrenchHoliday(date, options) && !isWeekend(date)) {
      holidays.push(date);
    }
  }
  return holidays;
}

function getWeekendBlocksInSpan(start, end) {
  const blocks = [];
  let date = start;

  while (compareDates(date, end) <= 0) {
    if (!isWeekend(date)) {
      date = addDays(date, 1);
      continue;
    }

    const blockStart = date;
    let blockEnd = date;
    while (compareDates(addDays(blockEnd, 1), end) <= 0 && isWeekend(addDays(blockEnd, 1))) {
      blockEnd = addDays(blockEnd, 1);
    }

    blocks.push({ start: blockStart, end: blockEnd });
    date = addDays(blockEnd, 1);
  }

  return blocks;
}

function dedupeCandidates(candidates, getKey) {
  const seen = new Set();
  return candidates.filter((candidate) => {
    const key = getKey(candidate);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function rankScenarios(scenarios) {
  const bestNoWorkMetric = scenarios
    .filter((scenario) => scenario.bridgeWorkDays === 0)
    .reduce((best, scenario) => Math.max(best, scenario.metric), -Infinity);
  const metricFilteredScenarios = scenarios.filter(
    (scenario) =>
      scenario.bridgeWorkDays === 0 ||
      bestNoWorkMetric === -Infinity ||
      scenario.metric > bestNoWorkMetric,
  );

  return dedupeEquivalentScenarios(
    filterDominatedScenarios(metricFilteredScenarios),
  );
}

function filterDominatedScenarios(scenarios) {
  return scenarios.filter(
    (scenario) =>
      !scenarios.some(
        (other) => other !== scenario && dominatesScenario(other, scenario),
      ),
  );
}

function dominatesScenario(candidate, scenario) {
  const sameStrategyWithBetterScore =
    getDominanceKey(candidate) === getDominanceKey(scenario) &&
    candidate.metric >= scenario.metric &&
    candidate.bridgeWorkDays <= scenario.bridgeWorkDays &&
    (candidate.metric > scenario.metric ||
      candidate.bridgeWorkDays < scenario.bridgeWorkDays);

  return sameStrategyWithBetterScore;
}

function getDominanceKey(scenario) {
  const firstLeave = scenario.leavePeriods[0];
  const bridgePositions = scenario.bridges
    .map((bridge) => getBridgePosition(scenario, bridge))
    .sort()
    .join("+");

  return [
    toISODate(firstLeave.start),
    toISODate(firstLeave.end),
    bridgePositions,
    getBreakLabel(scenario.bridges),
  ].join("|");
}

function makeOptionalScenario(
  title,
  leavePeriods,
  mandatoryWorkDays,
  mandatoryCalendarDays,
  earliestOptionalStart,
  options,
  explanation,
  bridges = [],
) {
  const usefulBridges = getMeaningfulBridges({ bridges });
  const periods = [mandatoryWorkDays, mandatoryCalendarDays, ...usefulBridges, ...leavePeriods]
    .filter(Boolean)
    .sort((a, b) => compareDates(a.start, b.start));
  const firstLeaveStart = leavePeriods[0].start;
  const lastLeaveEnd = leavePeriods[leavePeriods.length - 1].end;
  const returnToWorkDate = getNextBusinessDay(addDays(lastLeaveEnd, 1), options);
  const displayEnd = addDays(returnToWorkDate, -1);
  const spanStart = mandatoryWorkDays.start;
  const spanEnd = lastLeaveEnd;
  const calendarSpan = daysBetween(spanStart, spanEnd) + 1;
  const optionalLeaveCalendarDays = leavePeriods.reduce(
    (sum, period) => sum + period.length,
    0,
  );
  const bridgeWorkDays = usefulBridges.reduce((sum, period) => sum + period.workDays, 0);
  const equivalentLeaveDays =
    countBusinessDaysInSpan(spanStart, displayEnd, options) - bridgeWorkDays;
  const gainedDays = countNonWorkingDaysInSpan(spanStart, spanEnd, options);
  const metric = calendarSpan - bridgeWorkDays;

  return {
    title,
    periods,
    leavePeriods,
    bridges: usefulBridges,
    explanation,
    firstLeaveStart,
    lastLeaveEnd,
    returnToWorkDate,
    displayEnd,
    calendarSpan,
    optionalLeaveCalendarDays,
    bridgeWorkDays,
    equivalentLeaveDays,
    metric,
    gainedDays,
    options,
  };
}

function addBusinessDaysPeriod(start, count, options) {
  let date = start;
  let consumed = 0;
  while (consumed < count) {
    if (isBusinessDay(date, options)) {
      consumed += 1;
    }
    if (consumed < count) {
      date = addDays(date, 1);
    }
  }

  return {
    label: "3 jours ouvrés obligatoires",
    start,
    end: date,
    length: daysBetween(start, date) + 1,
    type: "mandatory",
    workDays: count,
  };
}

function makePeriod(label, start, length, type) {
  return {
    label,
    start,
    end: addDays(start, length - 1),
    length,
    type,
  };
}

function makeBridgePeriod(start, end, options) {
  if (compareDates(end, start) <= 0) {
    return null;
  }

  const bridgeEnd = addDays(end, -1);
  const length = daysBetween(start, bridgeEnd) + 1;
  const workDays = countBusinessDaysInSpan(start, bridgeEnd, options);
  const freeDays = length - workDays;

  if (workDays === 0) {
    return {
      label: "Coupure naturelle",
      start,
      end: bridgeEnd,
      length,
      type: "free",
      workDays: 0,
      freeDays,
    };
  }

  if (workDays > MAX_WORK_BRIDGE_DAYS || freeDays <= 1) {
    return null;
  }

  return {
    label: `Reprise ${workDays} jour${workDays > 1 ? "s" : ""}`,
    start,
    end: bridgeEnd,
    length,
    type: "work",
    workDays,
    freeDays,
  };
}

function describeSplit(firstLength, secondLength, bridges, options) {
  const worked = bridges.reduce((sum, bridge) => sum + bridge.workDays, 0);
  const free = bridges.reduce(
    (sum, bridge) => sum + countNonWorkingDaysInSpan(bridge.start, bridge.end, options),
    0,
  );

  if (worked === 0 && free > 0) {
    return `Fractionnement en ${firstLength} + ${secondLength} jours autour d'une coupure naturelle de ${free} jour${free > 1 ? "s" : ""}.`;
  }

  if (worked > 0) {
    return `Fractionnement en ${firstLength} + ${secondLength} jours avec ${worked} jour${worked > 1 ? "s" : ""} travaillé${worked > 1 ? "s" : ""} entre deux blocs pour capter ${free} jour${free > 1 ? "s" : ""} non travaillé${free > 1 ? "s" : ""}.`;
  }

  return `Fractionnement en ${firstLength} + ${secondLength} jours sans reprise entre les blocs.`;
}

function dedupeEquivalentScenarios(scenarios) {
  const seen = new Set();
  return scenarios.sort(compareScenarios).filter((scenario) => {
    const key = getScenarioStrategyKey(scenario);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function getScenarioStrategyKey(scenario) {
  const meaningfulBridges = getMeaningfulBridges(scenario);
  const workedPattern = meaningfulBridges
    .filter((period) => period.workDays > 0)
    .map((period) => `${getBridgePosition(scenario, period)}:${period.workDays}`)
    .sort()
    .join("+") || "0";
  const maxFreeDays = meaningfulBridges.reduce(
    (max, period) => Math.max(max, period.freeDays),
    0,
  );
  const breakQuality = maxFreeDays >= 3 ? "holiday-break" : `${maxFreeDays}-free-days`;

  return [
    `${scenario.leavePeriods.length}-block`,
    workedPattern,
    breakQuality,
  ].join("|");
}

function getBridgePosition(scenario, bridge) {
  const firstLeave = scenario.leavePeriods[0];
  if (compareDates(bridge.end, firstLeave.start) < 0) {
    return "before-first-block";
  }
  return "between-blocks";
}

function compareScenarios(a, b) {
  return (
    b.metric - a.metric ||
    a.bridgeWorkDays - b.bridgeWorkDays ||
    b.calendarSpan - a.calendarSpan ||
    compareDates(a.firstLeaveStart, b.firstLeaveStart)
  );
}

function renderResults(scenarios) {
  if (scenarios.length === 0) {
    results.innerHTML = `
      <section class="panel empty-results">
        <h2>Aucune option optimisée trouvée</h2>
        <p>Aucun fractionnement utile n'a été identifié autour d'un week-end ou d'un jour férié proche.</p>
      </section>
    `;
    return;
  }

  results.innerHTML = scenarios
    .map((scenario, index) => renderScenario(scenario, index === 0))
    .join("");
}

function renderScenario(scenario, isBest) {
  return `
    <article class="scenario ${isBest && !scenario.isReference ? "best" : ""} ${scenario.isReference ? "reference" : ""}">
      <div>
        <div class="scenario-header">
          <h3 class="scenario-title">${escapeHTML(getScenarioDisplayTitle(scenario))}</h3>
          ${isBest && !scenario.isReference ? '<span class="badge">Meilleur score</span>' : ""}
        </div>
        ${renderCalendarTable(scenario)}
        <p class="explanation">${escapeHTML(scenario.explanation)}</p>
      </div>
      <aside class="stats">
        <div class="stat"><span>Équivalent congés</span><strong>${scenario.equivalentLeaveDays} jours</strong></div>
        <div class="stat"><span>Jours travaillés</span><strong>${scenario.bridgeWorkDays} jours</strong></div>
        <div class="stat"><span>Fin du congé</span><strong>${formatDate(scenario.displayEnd)}</strong></div>
      </aside>
    </article>
  `;
}

function renderCalendarTable(scenario) {
  const rows = buildCalendarRows(scenario);

  return `
    <div class="calendar-wrap">
      <table class="calendar-table">
        <thead>
          <tr>
            <th>Mois</th>
            <th>Jour</th>
            <th>Jour</th>
            <th>Période</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(renderCalendarRow).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function buildCalendarRows(scenario) {
  const rows = [];
  let previousPeriodKey = "";

  for (
    let date = scenario.periods[0].start;
    compareDates(date, scenario.displayEnd) <= 0;
    date = addDays(date, 1)
  ) {
    const period = getDisplayPeriodForDate(scenario, date);
    const periodKey = period
      ? `${period.type}:${period.label}:${toISODate(period.start)}:${toISODate(period.end)}`
      : `outside:${toISODate(date)}`;
    const row = {
      date,
      period,
      dayType: getCalendarDayType(period, date, scenario.options),
      startsPeriod: periodKey !== previousPeriodKey,
      rowSpan: 1,
      startsMonth: false,
      showInlineMonth: false,
      monthRowSpan: 1,
    };

    if (row.startsPeriod && period) {
      row.rowSpan = countPeriodDaysFrom(scenario, period, date);
    }

    rows.push(row);
    previousPeriodKey = periodKey;
  }

  addMonthSpans(rows);
  return rows;
}

function renderCalendarRow(row) {
  return `
    <tr class="calendar-row ${row.dayType.className}">
      ${
        row.startsMonth
          ? `<td class="month-cell" rowspan="${row.monthRowSpan}">${formatMonth(row.date)}</td>`
          : row.showInlineMonth
            ? '<td class="month-placeholder"></td>'
            : ""
      }
      <td>
        <strong>${formatDayNumber(row.date)}</strong>
        ${row.showInlineMonth ? `<span class="inline-month">${formatMonthName(row.date)}</span>` : ""}
      </td>
      <td>${formatWeekday(row.date)}</td>
      ${
        row.startsPeriod
          ? `<td class="period-cell" rowspan="${row.rowSpan}">${renderCalendarPeriod(row.period)}</td>`
          : ""
      }
    </tr>
  `;
}

function addMonthSpans(rows) {
  let index = 0;
  while (index < rows.length) {
    const month = rows[index].date.getMonth();
    const year = rows[index].date.getFullYear();
    let span = 1;

    while (
      index + span < rows.length &&
      rows[index + span].date.getMonth() === month &&
      rows[index + span].date.getFullYear() === year
    ) {
      span += 1;
    }

    if (span <= 2) {
      for (let offset = 0; offset < span; offset += 1) {
        rows[index + offset].showInlineMonth = true;
      }
    } else {
      rows[index].startsMonth = true;
      rows[index].monthRowSpan = span;
    }
    index += span;
  }
}

function renderCalendarPeriod(period) {
  if (!period) {
    return "<strong>Hors période</strong>";
  }

  const typeLabels = {
    mandatory: "Obligatoire",
    leave: "Congé paternité",
    work: "Travaillé ou congé standard",
    free: "Coupure gratuite",
  };

  return `
    <strong>${escapeHTML(period.label)}</strong>
    <span>${typeLabels[period.type]} · ${period.length} jour${period.length > 1 ? "s" : ""}</span>
  `;
}

function getPeriodForDate(scenario, date) {
  return scenario.periods.find(
    (period) => compareDates(period.start, date) <= 0 && compareDates(period.end, date) >= 0,
  );
}

function getDisplayPeriodForDate(scenario, date) {
  const explicitPeriod = getPeriodForDate(scenario, date);
  if (
    explicitPeriod?.type === "work" &&
    !isBusinessDay(date, scenario.options)
  ) {
    return getImplicitFreePeriod(scenario, date, explicitPeriod);
  }

  if (
    explicitPeriod?.type === "work" &&
    isBusinessDay(date, scenario.options)
  ) {
    return getWorkedSubPeriod(scenario, date, explicitPeriod);
  }

  if (explicitPeriod) {
    return explicitPeriod;
  }

  if (isBusinessDay(date, scenario.options)) {
    return null;
  }

  return getImplicitFreePeriod(scenario, date);
}

function getWorkedSubPeriod(scenario, date, containingPeriod) {
  let start = date;
  let end = date;

  while (compareDates(start, containingPeriod.start) > 0) {
    const previous = addDays(start, -1);
    if (
      getPeriodForDate(scenario, previous) !== containingPeriod ||
      !isBusinessDay(previous, scenario.options)
    ) {
      break;
    }
    start = previous;
  }

  while (compareDates(end, containingPeriod.end) < 0) {
    const next = addDays(end, 1);
    if (
      getPeriodForDate(scenario, next) !== containingPeriod ||
      !isBusinessDay(next, scenario.options)
    ) {
      break;
    }
    end = next;
  }

  const length = daysBetween(start, end) + 1;
  return {
    label: `Reprise ${length} jour${length > 1 ? "s" : ""}`,
    start,
    end,
    length,
    type: "work",
    workDays: length,
    freeDays: 0,
  };
}

function getImplicitFreePeriod(scenario, date, containingPeriod = null) {
  let start = date;
  let end = date;
  const minDate = containingPeriod?.start || scenario.periods[0].start;
  const maxDate = containingPeriod?.end || scenario.displayEnd;

  while (compareDates(start, minDate) > 0) {
    const previous = addDays(start, -1);
    const previousPeriod = getPeriodForDate(scenario, previous);
    if (
      isBusinessDay(previous, scenario.options) ||
      (containingPeriod ? previousPeriod !== containingPeriod : previousPeriod)
    ) {
      break;
    }
    start = previous;
  }

  while (compareDates(end, maxDate) < 0) {
    const next = addDays(end, 1);
    const nextPeriod = getPeriodForDate(scenario, next);
    if (
      isBusinessDay(next, scenario.options) ||
      (containingPeriod ? nextPeriod !== containingPeriod : nextPeriod)
    ) {
      break;
    }
    end = next;
  }

  return {
    label: getFreePeriodLabel(start, end, scenario.options),
    start,
    end,
    length: daysBetween(start, end) + 1,
    type: "free",
    workDays: 0,
    freeDays: daysBetween(start, end) + 1,
  };
}

function getFreePeriodLabel(start, end, options) {
  let hasWeekend = false;
  let hasHoliday = false;

  for (let date = start; compareDates(date, end) <= 0; date = addDays(date, 1)) {
    hasWeekend = hasWeekend || isWeekend(date);
    hasHoliday = hasHoliday || isFrenchHoliday(date, options);
  }

  if (hasWeekend && hasHoliday) {
    return "Week-end + férié";
  }
  if (hasHoliday) {
    return "Férié";
  }
  return "Week-end";
}

function countPeriodDaysFrom(scenario, period, startDate) {
  return Math.min(
    daysBetween(startDate, period.end) + 1,
    daysBetween(startDate, scenario.displayEnd) + 1,
  );
}

function getCalendarDayType(period, date, options) {
  const classNames = {
    mandatory: "day-mandatory",
    leave: "day-leave",
    work: "day-work",
    free: "day-free",
  };

  if (period?.type === "work" && !isBusinessDay(date, options)) {
    return {
      className: "day-weekend-free",
    };
  }

  if (period?.type === "free" && !isBusinessDay(date, options)) {
    return {
      className: "day-weekend-free",
    };
  }

  return {
    className: period ? classNames[period.type] : "day-empty",
  };
}

function getScenarioDisplayTitle(scenario) {
  if (scenario.isReference) {
    return "Aucune optimisation (référence)";
  }

  const meaningfulBridges = getMeaningfulBridges(scenario);
  const breakLabel = getBreakLabel(meaningfulBridges);

  if (scenario.leavePeriods.length === 1) {
    if (meaningfulBridges.length === 0) {
      return "21 jours en une fois dès que possible";
    }
    return `21 jours en une fois après ${breakLabel}`;
  }

  const workedBridges = meaningfulBridges.filter((period) => period.workDays > 0);
  const freeBreakDays = meaningfulBridges.reduce(
    (sum, period) => sum + period.freeDays,
    0,
  );

  if (workedBridges.length === 0 && freeBreakDays > 0) {
    return `Fractionnement sur ${breakLabel}`;
  }

  if (workedBridges.length > 0) {
    const workedPattern = workedBridges
      .map((period) => period.workDays)
      .sort((a, b) => a - b)
      .join(" + ");
    return `Fractionnement sur ${breakLabel} avec reprise ${workedPattern} jour${workedPattern === "1" ? "" : "s"}`;
  }

  return "Fractionnement sans pont utile";
}

function getMeaningfulBridges(scenario) {
  return scenario.bridges.filter((period) => period.freeDays >= 2);
}

function getBreakLabel(bridges) {
  const maxFreeDays = bridges.reduce(
    (max, period) => Math.max(max, period.freeDays),
    0,
  );
  return maxFreeDays >= 3 ? "week-end prolongé / férié" : "week-end";
}

function renderPeriod(period) {
  const typeLabels = {
    mandatory: "obligatoire",
    leave: "congé paternité",
    work: "reprise",
    free: "week-end / férié",
  };

  return `
    <div class="period">
      <strong>${escapeHTML(period.label)} · ${formatRange(period.start, period.end)}</strong>
      <span>${period.length} jour${period.length > 1 ? "s" : ""} calendaire${period.length > 1 ? "s" : ""} · ${typeLabels[period.type]}</span>
    </div>
  `;
}

function isBusinessDay(date, options) {
  return !isWeekend(date) && !isFrenchHoliday(date, options);
}

function isWeekend(date) {
  const day = date.getDay();
  return day === 0 || day === 6;
}

function countBusinessDaysInSpan(start, end, options) {
  if (compareDates(end, start) < 0) {
    return 0;
  }

  let count = 0;
  for (let date = start; compareDates(date, end) <= 0; date = addDays(date, 1)) {
    if (isBusinessDay(date, options)) {
      count += 1;
    }
  }
  return count;
}

function countNonWorkingDaysInSpan(start, end, options) {
  if (compareDates(end, start) < 0) {
    return 0;
  }

  let count = 0;
  for (let date = start; compareDates(date, end) <= 0; date = addDays(date, 1)) {
    if (!isBusinessDay(date, options)) {
      count += 1;
    }
  }
  return count;
}

function countConsecutiveNonWorkingFrom(date, options) {
  let count = 0;
  for (let cursor = date; !isBusinessDay(cursor, options); cursor = addDays(cursor, 1)) {
    count += 1;
  }
  return count;
}

function getNextBusinessDay(date, options) {
  let cursor = date;
  while (!isBusinessDay(cursor, options)) {
    cursor = addDays(cursor, 1);
  }
  return cursor;
}

function isFrenchHoliday(date, options) {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const fixedHoliday = [
    "1-1",
    "5-1",
    "5-8",
    "7-14",
    "8-15",
    "11-1",
    "11-11",
    "12-25",
  ].includes(`${month}-${day}`);

  if (fixedHoliday) {
    return true;
  }

  const easter = getEasterDate(year);
  const movableHolidays = [
    addDays(easter, 1),
    addDays(easter, 39),
    ...(options.pentecostOff ? [addDays(easter, 50)] : []),
  ];

  return movableHolidays.some((holiday) => sameDay(holiday, date));
}

function getEasterDate(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

function parseISODate(value) {
  if (!value) {
    return null;
  }
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function toISODate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addDays(date, days) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function daysBetween(start, end) {
  return Math.round((stripTime(end) - stripTime(start)) / MS_PER_DAY);
}

function compareDates(a, b) {
  return stripTime(a) - stripTime(b);
}

function sameDay(a, b) {
  return compareDates(a, b) === 0;
}

function stripTime(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function formatDate(date) {
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function formatDayNumber(date) {
  return new Intl.DateTimeFormat("fr-FR", {
    day: "2-digit",
  }).format(date);
}

function formatMonth(date) {
  return new Intl.DateTimeFormat("fr-FR", {
    month: "long",
    year: "numeric",
  }).format(date);
}

function formatMonthName(date) {
  return new Intl.DateTimeFormat("fr-FR", {
    month: "long",
  }).format(date);
}

function formatWeekday(date) {
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
  }).format(date);
}

function formatRange(start, end) {
  if (sameDay(start, end)) {
    return formatDate(start);
  }
  return `${formatDate(start)} au ${formatDate(end)}`;
}

function escapeHTML(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

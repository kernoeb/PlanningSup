import type { CalendarEvent } from '@schedule-x/calendar'
import type { LaneItem, LanePosition } from '@web/utils/planning-lanes'
import type { Ref } from 'vue'
import type { EventWithFullId } from './usePlanningData'
import type { AllowedTimezones } from './useTimezone'

import { createCalendar, createViewDay, createViewMonthAgenda, createViewMonthGrid, createViewWeek } from '@schedule-x/calendar'
import { createCalendarControlsPlugin } from '@schedule-x/calendar-controls'
import { createCurrentTimePlugin } from '@schedule-x/current-time'
import { createEventsServicePlugin } from '@schedule-x/events-service'
import { mergeLocales, translations } from '@schedule-x/translations'

import { onKeyStroke, useDebounceFn, useStyleTag, useWindowSize } from '@vueuse/core'

import buildCalendarsUtil from '@web/utils/calendars'
import { buildEventKey, mergeDuplicateEvents } from '@web/utils/events'
import { computePlanningLanes, laneClassName, laneStyleSheet } from '@web/utils/planning-lanes'
import { computed, shallowRef, unref, watch } from 'vue'
import { useCalendarResponsiveView } from './useCalendarResponsiveView'
import { usePlanningData } from './usePlanningData'
import { useSharedSettings } from './useSettings'
import { useSharedTheme } from './useTheme'
import { useViewport } from './useViewport'

const NON_WORD_DASH_RE = /[^\w-]/g
const NO_LANES: ReadonlyMap<string, LanePosition> = new Map()

function mapApiEventToCalendarEvent(
  event: EventWithFullId,
  timezone: NonNullable<AllowedTimezones>,
  lane?: LanePosition,
) {
  const start = event.startDate.toTemporalInstant().toZonedDateTimeISO(timezone)
  const end = event.endDate.toTemporalInstant().toZonedDateTimeISO(timezone)

  const id = `${event.fullId}_${event.uid}`.replace(NON_WORD_DASH_RE, '_') // valid HTML id (querySelector)
  const additionalClasses = [`custom-event-${event.categoryId}`]
  if (lane) additionalClasses.push(laneClassName(lane))
  return {
    ...event,
    id,
    title: event.summary,
    start,
    end,
    calendarId: event.categoryId,
    _options: {
      disableDND: true,
      disableResize: true,
      additionalClasses,
    },
  } satisfies CalendarEvent
}

/**
 * usePlanningCalendar
 *
 * Initializes the ScheduleX calendar once and updates its events when the current
 * planning changes. Returns the calendar instance ref and useful plugins.
 *
 * Example:
 * const { calendarApp, reload } = usePlanningCalendar({ timezone })
 */
export function usePlanningCalendar(options: {
  timezone: Ref<NonNullable<AllowedTimezones>>
  onUserInteraction?: (reason: string) => void
}) {
  const timezoneRef = options.timezone
  const timezoneValue = computed(() => unref(timezoneRef))
  const onUserInteraction = options.onUserInteraction ?? (() => {})

  const calendarApp = shallowRef<ReturnType<typeof createCalendar> | null>(null)
  const eventsServicePlugin = createEventsServicePlugin()
  const calendarControls = createCalendarControlsPlugin()

  // Selected event for the bottom modal
  const selectedEvent = shallowRef<CalendarEvent | null>(null)
  const { currentView, preferredView, updateCurrentView } = useCalendarResponsiveView({ calendarControls, calendarApp })
  const { isSmallScreen } = useViewport()

  const settings = useSharedSettings()
  const planning = usePlanningData()
  const { isDark: uiIsDark } = useSharedTheme()
  const { height: windowHeight } = useWindowSize()

  const uiOverhead = 64 + 47 + 68 // first header + schedule-x controls header + schedule-x grid header
  const minHeight = 500

  // Responsive grid height: use window height minus UI overhead, with min 550
  const responsiveGridHeight = computed(() => {
    return Math.max(minHeight, windowHeight.value - uiOverhead)
  })

  // Keyboard navigation: ArrowRight => next week, ArrowLeft => previous week
  const currentDate = shallowRef(Temporal.Now.zonedDateTimeISO(timezoneValue.value).toPlainDate())

  const loading = computed(() => planning.loading.value)

  function nextPeriod() {
    if (!calendarApp.value) return
    onUserInteraction('nextPeriod')
    const view = currentView.value
    if (!view) return null
    const days
      = view === 'month-grid' || view === 'month-agenda'
        ? 30
        : view === 'week'
          ? 7
          : 1
    currentDate.value = currentDate.value.add({ days })
    calendarControls.setDate(currentDate.value)
  }

  function prevPeriod() {
    if (!calendarApp.value) return
    onUserInteraction('prevPeriod')
    const view = currentView.value
    if (!view) return null
    const days
      = view === 'month-grid' || view === 'month-agenda'
        ? 30
        : view === 'week'
          ? 7
          : 1
    currentDate.value = currentDate.value.subtract({ days })
    calendarControls.setDate(currentDate.value)
  }

  onKeyStroke('ArrowRight', (e) => {
    // Ignore if the target is a text field
    const target = e.target as HTMLElement
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return

    // Ignore if any dialog is open
    if (document.querySelector('dialog[open]')) return

    e.preventDefault()
    onUserInteraction('key:ArrowRight')
    nextPeriod()
  }, { dedupe: true })

  onKeyStroke('ArrowLeft', (e) => {
    // Ignore if the target is a text field
    const target = e.target as HTMLElement
    if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) return

    // Ignore if any dialog is open
    if (document.querySelector('dialog[open]')) return

    e.preventDefault()
    onUserInteraction('key:ArrowLeft')
    prevPeriod()
  }, { dedupe: true })

  const displayedEvents = computed(() =>
    settings.mergeDuplicates.value ? mergeDuplicateEvents(planning.events.value) : planning.events.value,
  )

  const eventWidth = computed(() => {
    const view = currentView.value ?? preferredView.value
    return isSmallScreen.value && view === 'day' ? 100 : 98
  })

  // Keyed by index in `displayedEvents`: an upstream UID can repeat, so the event id is not unique.
  const lanePositions = computed<ReadonlyMap<string, LanePosition>>(() => {
    const fullIds = planning.planningFullIds.value ?? []
    if (!settings.splitPlannings.value || fullIds.length < 2) return NO_LANES

    const merge = settings.mergeDuplicates.value
    const tz = timezoneValue.value
    const laneOf = new Map(fullIds.map((id, i) => [id, i]))
    // A merged duplicate keeps the lanes of every planning that holds it.
    const sharedLanes = new Map<string, number[]>()
    if (merge) {
      for (const e of planning.events.value) {
        const lane = laneOf.get(e.fullId)
        if (lane === undefined) continue
        const key = buildEventKey(e)
        const lanes = sharedLanes.get(key)
        if (lanes) lanes.push(lane)
        else sharedLanes.set(key, [lane])
      }
    }

    const items: LaneItem[] = []
    displayedEvents.value.forEach((e, i) => {
      // Like Schedule X: an event that ends on another day sits in the all-day row, not in the time grid.
      const startDay = e.startDate.toTemporalInstant().toZonedDateTimeISO(tz).toPlainDate()
      const endDay = e.endDate.toTemporalInstant().toZonedDateTimeISO(tz).toPlainDate()
      if (!startDay.equals(endDay)) return
      const lane = laneOf.get(e.fullId)
      const lanes = merge ? sharedLanes.get(buildEventKey(e)) : undefined
      items.push({ id: String(i), start: e.startDate.getTime(), end: e.endDate.getTime(), lanes: lanes ?? (lane === undefined ? [] : [lane]) })
    })
    return computePlanningLanes(items, fullIds.length, 100)
  })

  const laneTitles = computed(() => {
    if (lanePositions.value === NO_LANES) return []
    return planning.planningFullIds.value.map(id => planning.titles.value[id] ?? '...')
  })

  useStyleTag(computed(() => laneStyleSheet(lanePositions.value.values(), eventWidth.value)), { id: 'planning-lanes' })

  function getMappedEvents(tz: NonNullable<AllowedTimezones>) {
    const lanes = lanePositions.value
    return displayedEvents.value.map((e, i) => mapApiEventToCalendarEvent(e, tz, lanes.get(String(i))))
  }

  function getWeekOptions() {
    return {
      nDays: settings.weekNDays.value,
      gridHeight: responsiveGridHeight.value,
      eventWidth: eventWidth.value,
      // Side by side, so an overlapped course does not hide its time under the next one.
      eventOverlap: false,
    }
  }

  function initOrUpdate(forceRecreate = false) {
    const hasSelection = (planning.planningFullIds.value?.length ?? 0) > 0

    // If there is no selection, unmount the calendar (avoid updating plugins without a backing app)
    if (!hasSelection) {
      if (calendarApp.value) calendarApp.value = null
      return
    }

    const timezone = timezoneValue.value
    const mappedEvents = getMappedEvents(timezone)

    if (!calendarApp.value || forceRecreate) {
      // Preserve current state (view and date) when recreating
      const isRecreate = !!calendarApp.value
      const prevView = isRecreate ? calendarControls.getView() : undefined
      const prevDate = isRecreate ? currentDate.value : undefined

      // Determine initial selected date (skip weekend if weekends are hidden)
      let initialSelectedDate = currentDate.value
      if (!isRecreate && settings.showWeekends.value === false) {
        const dow = initialSelectedDate.dayOfWeek // 1 = Monday ... 7 = Sunday
        if (dow === 6) initialSelectedDate = initialSelectedDate.add({ days: 2 }) // Saturday -> Monday
        else if (dow === 7) initialSelectedDate = initialSelectedDate.add({ days: 1 }) // Sunday -> Monday
        currentDate.value = initialSelectedDate
      }

      calendarApp.value = createCalendar({
        views: [
          createViewDay(),
          createViewWeek(),
          createViewMonthGrid(),
          createViewMonthAgenda(),
        ],
        defaultView: prevView ?? (currentView.value ?? preferredView.value),
        locale: 'fr-FR',
        isDark: uiIsDark.value,
        timezone,
        selectedDate: initialSelectedDate,
        showWeekNumbers: true,
        dayBoundaries: { start: '07:00', end: '20:00' },
        weekOptions: getWeekOptions(),
        calendars: buildCalendarsUtil(settings.colors.value),
        events: mappedEvents,
        plugins: [
          calendarControls,
          eventsServicePlugin,
          createCurrentTimePlugin(),
        ],
        translations: mergeLocales(translations),
        callbacks: {
          onRangeUpdate: () => {
            updateCurrentView(calendarControls.getView())
          },
          onEventClick: (calendarEvent: CalendarEvent) => {
            onUserInteraction('eventClick')
            selectedEvent.value = calendarEvent
          },
        },
      })

      updateCurrentView(calendarControls.getView())

      // Restore previous state if available
      if (prevView) {
        calendarControls.setView?.(prevView)
      }
      if (isRecreate && prevDate) {
        calendarControls.setDate?.(prevDate)
      }
    } else {
      eventsServicePlugin.set(mappedEvents)
    }
  }

  // Sync on planning change and when new events arrive
  watch(planning.planningFullIds, () => {
    void initOrUpdate()
  }, { immediate: true })

  watch([displayedEvents, lanePositions], () => {
    if (calendarApp.value) {
      eventsServicePlugin.set(getMappedEvents(timezoneValue.value))
    }
  })

  // Update calendars palette in place when colors change
  watch(() => settings.colors.value, () => {
    if (!calendarApp.value) return
    calendarControls.setCalendars(buildCalendarsUtil(settings.colors.value))
  }, { deep: true })

  // Update calendar when theme darkness changes
  watch(uiIsDark, (isDark) => {
    calendarApp.value?.setTheme(isDark ? 'dark' : 'light')
  })

  // Update calendar when the number of days in week view changes
  // No calendar yet (no planning selected): the plugin has no app, and createCalendar reads the setting later.
  watch(() => settings.weekNDays.value, () => {
    if (!calendarApp.value) return
    calendarControls.setWeekOptions(getWeekOptions())
  })

  // Keep week options in sync with the current view and responsive mode (eventWidth depends on view).
  watch([currentView, isSmallScreen], () => {
    if (!calendarApp.value) return
    calendarControls.setWeekOptions(getWeekOptions())
  })

  // Update grid height when window is resized
  const debouncedUpdateGridHeight = useDebounceFn(() => {
    if (!calendarApp.value) return
    calendarControls.setWeekOptions(getWeekOptions())
  }, 150)
  watch(responsiveGridHeight, debouncedUpdateGridHeight)

  // Update calendar when timezone changes
  watch(timezoneValue, () => {
    calendarControls.setTimezone(timezoneValue.value)
  })

  // Manual reload if needed by UI
  function reload() {
    onUserInteraction('reload')
    void planning.refresh()
  }

  // Go to today's date
  function goToToday() {
    if (!calendarApp.value) return
    onUserInteraction('goToToday')
    currentDate.value = Temporal.Now.zonedDateTimeISO(timezoneValue.value).toPlainDate()
    calendarControls.setDate(currentDate.value)
  }

  // Set the calendar view (allows any view even on mobile)
  function setView(view: 'day' | 'week' | 'month-grid' | 'month-agenda') {
    if (!calendarApp.value) return
    onUserInteraction(`setView:${view}`)
    calendarControls.setView(view)
    updateCurrentView(view)
  }

  // Calendar initializes when planning data is available via the watch

  // Humanized cumulated event duration for the current view range
  const nbHours = computed<string | null>(() => {
    const events = displayedEvents.value ?? []
    if (!events.length) return null

    // Resolve current range [startMs, endMs]
    const view = currentView.value
    if (!view) return null

    const cd = currentDate.value
    const N_DAYS = settings.weekNDays.value
    let rangeStartMs = 0
    let rangeEndMs = 0

    const toMsRangeForPlainDate = (pd: any) => {
      const y = pd.year as number
      const m = pd.month as number
      const d = pd.day as number
      const start = new Date(y, m - 1, d, 0, 0, 0, 0).getTime()
      const end = new Date(y, m - 1, d, 23, 59, 59, 999).getTime()
      return [start, end] as const
    }

    if (view === 'day') {
      [rangeStartMs, rangeEndMs] = toMsRangeForPlainDate(cd)
    } else if (view === 'week') {
      const dow = (cd as any).dayOfWeek as number // 1 = Monday ... 7 = Sunday
      const startOfWeek = cd.subtract({ days: dow - 1 })
      const endOfWeek = startOfWeek.add({ days: N_DAYS - 1 })
      const weekStart = new Date(startOfWeek.year, startOfWeek.month - 1, startOfWeek.day, 0, 0, 0, 0).getTime()
      const weekEnd = new Date(endOfWeek.year, endOfWeek.month - 1, endOfWeek.day, 23, 59, 59, 999).getTime()
      rangeStartMs = weekStart
      rangeEndMs = weekEnd
    } else if (view === 'month-grid' || view === 'month-agenda') {
      const firstOfMonth = cd.with({ day: 1 })
      const nextMonth = firstOfMonth.add({ months: 1 })
      const lastOfMonth = nextMonth.subtract({ days: 1 })
      const monthStart = new Date(firstOfMonth.year, firstOfMonth.month - 1, firstOfMonth.day, 0, 0, 0, 0).getTime()
      const monthEnd = new Date(lastOfMonth.year, lastOfMonth.month - 1, lastOfMonth.day, 23, 59, 59, 999).getTime()
      rangeStartMs = monthStart
      rangeEndMs = monthEnd
    } else {
      [rangeStartMs, rangeEndMs] = toMsRangeForPlainDate(cd)
    }

    // Collect overlapping event intervals within range, clipped to range
    const intervals: Array<{ s: number, e: number }> = []
    for (const ev of events) {
      const s = ev.startDate instanceof Date ? ev.startDate.getTime() : new Date(ev.startDate as any).getTime()
      const e = ev.endDate instanceof Date ? ev.endDate.getTime() : new Date(ev.endDate as any).getTime()
      const start = Math.max(s, rangeStartMs)
      const end = Math.min(e, rangeEndMs)
      if (end > start) intervals.push({ s: start, e: end })
    }

    if (intervals.length === 0) return null

    // Merge overlapping intervals (union) and sum durations
    intervals.sort((a, b) => a.s - b.s)
    let totalMs = 0
    let curS = intervals[0]!.s
    let curE = intervals[0]!.e
    for (let i = 1; i < intervals.length; i++) {
      const { s, e } = intervals[i]!
      if (s <= curE) {
        curE = Math.max(curE, e)
      } else {
        totalMs += (curE - curS)
        curS = s
        curE = e
      }
    }
    totalMs += (curE - curS)

    if (totalMs <= 0) return null

    const totalMinutes = Math.round(totalMs / 60000)
    const hours = Math.floor(totalMinutes / 60)
    const minutes = totalMinutes % 60
    if (hours > 0 && minutes > 0) return `${hours}h${minutes}m`
    if (hours > 0) return `${hours}h`
    return `${minutes}m`
  })

  // Close the event modal
  function closeEventModal() {
    selectedEvent.value = null
  }

  return {
    calendarApp,
    calendarControls,
    eventsServicePlugin,
    selectedEvent,
    closeEventModal,
    planningTitles: planning.titles,
    laneTitles,
    eventWidth,
    nbHours,
    nextPeriod,
    prevPeriod,
    goToToday,
    setView,
    currentDate,
    currentView,
    reload,
    loading,
  }
}

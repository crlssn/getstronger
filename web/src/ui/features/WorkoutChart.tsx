import type { VolumeGranularity, VolumeSeries } from '@/utils/dailyVolume'
import type { ChartOptions } from 'chart.js'

import { BarElement, CategoryScale, Chart as ChartJS, LinearScale, Tooltip } from 'chart.js'
import { Bar } from 'react-chartjs-2'
import { useTranslation } from 'react-i18next'

import { WeightUnit } from '@/proto/api/v1/shared_pb'
import { selectTheme, useLocaleStore } from '@/stores/locale'
import { usePreferencesStore } from '@/stores/preferences'
import { borderColor, chartBarColor, inkColor, subtleColor } from '@/ui/chartTokens'
import { latestValueLabel } from '@/ui/features/latestValueLabel'
import { formatWeightIn } from '@/utils/exerciseMeasurements'
import { convertWeight } from '@/utils/weightUnits'
import { usePrefersReducedMotion } from '@/utils/usePrefersReducedMotion'
import styles from './WorkoutChart.module.css'

ChartJS.register(Tooltip, BarElement, CategoryScale, LinearScale)

const chartLabel: Record<VolumeGranularity, string> = {
  day: 'progress.volumeChartAria',
  week: 'progress.volumeChartWeeklyAria',
  month: 'progress.volumeChartMonthlyAria',
}

/** Below this a bar chart is drawing a statistic, not a trend. */
const minimumTrendPoints = 3

interface Props {
  series: VolumeSeries
}

/**
 * Training volume as bars, at the grain its series was bucketed to.
 *
 * One bar filling the whole card is a figure pretending to be a trend, so under
 * three points it is read out instead.
 */
export const WorkoutChart = ({ series: { granularity, points } }: Props) => {
  const { t } = useTranslation()
  const weightUnit = usePreferencesStore((state) => state.weightUnit)

  const stillness = usePrefersReducedMotion()
  // Subscribed for the re-render alone: the token reads below answer in
  // whichever palette is on the root element by then.
  useLocaleStore(selectTheme)

  if (points.length === 0) return null

  if (points.length < minimumTrendPoints) {
    const latest = points[points.length - 1]

    return (
      <div className={styles.figure}>
        <strong>
          {formatWeightIn(latest?.volume ?? 0, weightUnit)}
          <span aria-hidden="true"> · </span>
          <span className={styles.figureDate}>{latest?.label}</span>
        </strong>
        <small>
          {points.length === 1 ? t('progress.volumeSinglePoint') : t('progress.volumeFewPoints')}
        </small>
      </div>
    )
  }

  const options: ChartOptions<'bar'> = {
    // A canvas animation is still an animation, and no media query reaches one.
    animation: stillness ? false : undefined,
    maintainAspectRatio: false,
    responsive: true,
    layout: {
      // Room for the value pill above the tallest bar.
      padding: { top: 28 },
    },
    scales: {
      // The value label above the current bar carries the number, so the y
      // axis says nothing: no labels, no title, no gridlines. One baseline
      // hairline under the bars is all the scaffolding the trend needs.
      x: {
        border: { color: borderColor() },
        grid: { display: false },
        ticks: {
          display: true,
          maxTicksLimit: 7,
          // Horizontal always — a rotated label is unreadable at a glance —
          // and the current period reads in ink where the rest stay subtle.
          maxRotation: 0,
          color: (context) => (context.index === points.length - 1 ? inkColor() : subtleColor()),
          font: (context) => (context.index === points.length - 1 ? { weight: 700 } : {}),
        },
        title: { display: false },
      },
      y: {
        border: { display: false },
        grid: { display: false },
        ticks: { display: false },
        title: { display: false },
        beginAtZero: true,
      },
    },
    plugins: {
      legend: { display: false },
    },
  }

  const data = {
    labels: points.map((point) => point.label),
    datasets: [
      {
        // The latest bar is picked out by weight, not by hue: it takes full
        // ink and the rest step back to the pale neutral. Green was saying
        // "this week" here as well as four other things.
        backgroundColor: points.map((_, index) =>
          index === points.length - 1 ? inkColor() : chartBarColor(),
        ),
        borderRadius: 8,
        // Converted here because the value pill prints whatever the bar holds.
        data: points.map((point) => convertWeight(point.volume, WeightUnit.KILOGRAMS, weightUnit)),
        label: t('progress.trainingVolume'),
      },
    ],
  }

  return (
    <div className={styles.frame}>
      <Bar
        data={data}
        options={options}
        plugins={[latestValueLabel]}
        aria-label={t(chartLabel[granularity])}
        role="img"
      />
    </div>
  )
}

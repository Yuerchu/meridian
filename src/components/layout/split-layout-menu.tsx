import './split-layout-menu.css'
import { useRef, useState } from 'react'
import { Button as AriaButton, Dialog } from 'react-aria-components'
import { useTranslation } from 'react-i18next'
import { Grid2x2, LayoutColumns, PanelBottom, PanelRight } from '@keyline-icons/react/two-tone'

import { Button } from '@/components/yuerchu-ui/components/button/button'
import { Popover } from '@/components/yuerchu-ui/components/popover/popover'
import { Tooltip, TooltipTrigger } from '@/components/yuerchu-ui/components/tooltip/tooltip'
import { leafCount, type SplitPresetId } from '@/lib/split-tree'
import { useSplitLayoutStore } from '@/stores/split-layout-store'
import { useDismissOnOutsidePress } from '@/utils/use-dismiss-on-outside-press'

interface PresetDef {
  id: SplitPresetId
  labelKey: string
  /** SVG rectangles in a 28×18 viewBox depicting the split layout. */
  cells: readonly [x: number, y: number, w: number, h: number][]
}

const PRESETS: readonly PresetDef[] = [
  { id: '1x1', labelKey: 'split.preset.1x1', cells: [[1, 1, 26, 16]] },
  {
    id: '1x2',
    labelKey: 'split.preset.1x2',
    cells: [
      [1, 1, 12, 16],
      [15, 1, 12, 16],
    ],
  },
  {
    id: '2x1',
    labelKey: 'split.preset.2x1',
    cells: [
      [1, 1, 26, 7],
      [1, 10, 26, 7],
    ],
  },
  {
    id: '1+2',
    labelKey: 'split.preset.1+2',
    cells: [
      [1, 1, 12, 16],
      [15, 1, 12, 7],
      [15, 10, 12, 7],
    ],
  },
  {
    id: '2x2',
    labelKey: 'split.preset.2x2',
    cells: [
      [1, 1, 12, 7],
      [15, 1, 12, 7],
      [1, 10, 12, 7],
      [15, 10, 12, 7],
    ],
  },
  {
    id: '3x1',
    labelKey: 'split.preset.3x1',
    cells: [
      [1, 1, 7.5, 16],
      [10.25, 1, 7.5, 16],
      [19.5, 1, 7.5, 16],
    ],
  },
  {
    id: '3x2',
    labelKey: 'split.preset.3x2',
    cells: [
      [1, 1, 7.5, 7],
      [10.25, 1, 7.5, 7],
      [19.5, 1, 7.5, 7],
      [1, 10, 7.5, 7],
      [10.25, 10, 7.5, 7],
      [19.5, 10, 7.5, 7],
    ],
  },
  {
    id: '4x2',
    labelKey: 'split.preset.4x2',
    cells: [
      [1, 1, 5.25, 7],
      [7.9, 1, 5.25, 7],
      [14.8, 1, 5.25, 7],
      [21.75, 1, 5.25, 7],
      [1, 10, 5.25, 7],
      [7.9, 10, 5.25, 7],
      [14.8, 10, 5.25, 7],
      [21.75, 10, 5.25, 7],
    ],
  },
]

function PresetIcon({ cells }: { cells: PresetDef['cells'] }) {
  return (
    // eslint-disable-next-line no-restricted-syntax -- miniature split-grid layout diagram
    <svg width="28" height="18" viewBox="0 0 28 18" fill="none" aria-hidden className="m-split-menu__svg">
      {cells.map(([x, y, w, h], index) => (
        <rect key={index} x={x} y={y} width={w} height={h} rx="1.5" className="m-split-menu__cell" />
      ))}
    </svg>
  )
}

export function SplitLayoutMenu() {
  const { t } = useTranslation()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [isOpen, setIsOpen] = useState(false)

  const root = useSplitLayoutStore((s) => s.root)
  const focusedPaneId = useSplitLayoutStore((s) => s.focusedPaneId)
  const applyPreset = useSplitLayoutStore((s) => s.applyPreset)
  const splitEmpty = useSplitLayoutStore((s) => s.splitEmpty)
  const equalize = useSplitLayoutStore((s) => s.equalize)
  const closeOtherPanes = useSplitLayoutStore((s) => s.closeOtherPanes)

  const paneCount = leafCount(root)
  const multiPane = paneCount > 1

  useDismissOnOutsidePress(isOpen, () => setIsOpen(false), [triggerRef, popoverRef])

  return (
    <>
      <TooltipTrigger isDisabled={isOpen}>
        <Button
          ref={triggerRef}
          icon={multiPane ? <Grid2x2 /> : <LayoutColumns />}
          size="sm"
          variant="ghost"
          aria-label={t('split.menuTitle')}
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          aria-pressed={multiPane}
          onPress={() => setIsOpen((open) => !open)}
        />
        <Tooltip placement="bottom">{t('split.menuTitle')}</Tooltip>
      </TooltipTrigger>
      <Popover
        ref={popoverRef}
        triggerRef={triggerRef}
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        placement="bottom end"
        offset={8}
        isNonModal
        shouldCloseOnInteractOutside={(element) => !triggerRef.current?.contains(element)}
        className="m-split-menu__popover"
      >
        <Dialog aria-label={t('split.menuTitle')} className="m-split-menu__dialog">
          <div className="m-split-menu__header">
            <span className="m-split-menu__heading">{t('split.menuTitle')}</span>
            {multiPane && <span className="m-split-menu__count">{t('split.paneCount', { count: paneCount })}</span>}
          </div>

          <div className="m-split-menu__grid" role="group" aria-label={t('split.presetsGroup')}>
            {PRESETS.map((preset) => (
              <AriaButton
                key={preset.id}
                className="m-split-menu__preset"
                aria-label={t(preset.labelKey)}
                onPress={() => {
                  applyPreset(preset.id)
                  setIsOpen(false)
                }}
              >
                <PresetIcon cells={preset.cells} />
                <span className="m-split-menu__preset-label">{preset.id}</span>
              </AriaButton>
            ))}
          </div>

          <div className="m-split-menu__actions">
            <Button
              variant="secondary"
              size="sm"
              icon={<PanelRight />}
              onPress={() => {
                splitEmpty(focusedPaneId, 'right')
                setIsOpen(false)
              }}
            >
              {t('split.splitRight')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<PanelBottom />}
              onPress={() => {
                splitEmpty(focusedPaneId, 'bottom')
                setIsOpen(false)
              }}
            >
              {t('split.splitDown')}
            </Button>
            {multiPane && (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    equalize()
                    setIsOpen(false)
                  }}
                >
                  {t('split.equalize')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    closeOtherPanes()
                    setIsOpen(false)
                  }}
                >
                  {t('split.closeOthers')}
                </Button>
              </>
            )}
          </div>
        </Dialog>
      </Popover>
    </>
  )
}

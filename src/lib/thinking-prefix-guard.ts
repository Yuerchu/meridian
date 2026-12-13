import type { TFunction } from 'i18next'
import { api } from '@/api'
import type { ConfirmOptions } from '@/hooks/use-confirm'
import type { PrefixBoundThinkingImpactReadRequest } from '@/types'

export type PrefixBoundThinkingScope = PrefixBoundThinkingImpactReadRequest

export const GLOBAL_THINKING_PREFIX_SCOPE: PrefixBoundThinkingScope = {
  assistant_id: null,
  provider_id: null,
  model_id: null,
}

export interface PrefixChangeGuardResult {
  proceed: boolean
  affectedConversations: number
}

/**
 * Checks whether saving a prefix-breaking change (System Prompt, tools,
 * MCP servers/tools/policies, skills, or model server tools) affects active
 * conversations holding Anthropic Preserved Thinking blocks.
 *
 * When at least one conversation is affected, opens a secondary confirmation
 * warning explaining that:
 *   1. historical thinking chains must be discarded (otherwise Anthropic GA
 *      rejects subsequent turns with HTTP 400),
 *   2. most historical messages will suffer prompt cache misses, and
 *   3. without prior thinking context, model reasoning quality degrades.
 *
 * Defaults to Cancel (no change). Only returns `{ proceed: true }` when zero
 * conversations are affected or the user explicitly confirms.
 */
export async function confirmPrefixBoundThinkingChange(
  scope: PrefixBoundThinkingScope,
  confirm: (options: ConfirmOptions) => Promise<boolean>,
  t: TFunction,
): Promise<PrefixChangeGuardResult> {
  const { affected_conversations } = await api.conversations.getPrefixBoundThinkingImpact(scope)
  if (affected_conversations <= 0) {
    return { proceed: true, affectedConversations: 0 }
  }
  const ok = await confirm({
    heading: t('settings.thinkingPrefixWarning.title'),
    description: t('settings.thinkingPrefixWarning.body', { count: affected_conversations }),
    confirmLabel: t('settings.thinkingPrefixWarning.confirm'),
    cancelLabel: t('settings.thinkingPrefixWarning.cancel'),
    tone: 'danger',
  })
  return { proceed: ok, affectedConversations: affected_conversations }
}

/**
 * Strips invalidated Anthropic thinking wire blocks from affected active
 * conversations after the user confirmed and the configuration save succeeded.
 */
export async function commitPrefixBoundThinkingReset(
  scope: PrefixBoundThinkingScope,
  affectedConversations: number,
): Promise<void> {
  if (affectedConversations <= 0) return
  await api.conversations.resetPrefixBoundThinking(scope)
}

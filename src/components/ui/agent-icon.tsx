import { Cloud, Message, SquareTerminal } from '@keyline-icons/react/two-tone'
// The leaves, not the icon. `es/ClaudeCode` / `es/Antigravity` are compounds
// that import all five of their variants eagerly, and two of them — `Avatar`
// and `Combine` — reach `../../features/`, which imports `@lobehub/ui`.
// `Mono` and `Color` reach `react` and a sibling style module and nothing else.
import AntigravityMono from '@lobehub/icons/es/Antigravity/components/Mono'
import AntigravityColor from '@lobehub/icons/es/Antigravity/components/Color'
import ClaudeCodeMono from '@lobehub/icons/es/ClaudeCode/components/Mono'
import ClaudeCodeColor from '@lobehub/icons/es/ClaudeCode/components/Color'
import type { AcpBuiltinKind } from '@/types'
import './agent-icon.css'

/**
 * Whose conversation this is, in one glyph.
 *
 * Straight from the package rather than through `ui/model-icon`, which matches
 * a name against every logo it knows and so has to pull all of them. A
 * `Suspense` boundary per sidebar row to defer one named icon would cost more
 * than it saved.
 */
export function ConversationIcon({
  agentKind,
  acpBuiltinKind,
}: {
  agentKind?: string | null
  acpBuiltinKind?: AcpBuiltinKind | null
}) {
  // Mono, not colour: these rows are monochrome and take their colour from the
  // row's state — muted, hovered, current — and a hardcoded brand hex would
  // ignore all three and read as a selection that had not applied.
  if (agentKind === 'acp') {
    if (acpBuiltinKind === 'claude_code') return <ClaudeCodeMono aria-hidden />
    if (acpBuiltinKind === 'antigravity') return <AntigravityMono aria-hidden />
    return <SquareTerminal className="m-agent-icon" aria-hidden />
  }
  if (agentKind === 'remote_agent') return <Cloud className="m-agent-icon" aria-hidden />
  // Everything else, including the hook gates' review transcripts and a
  // delegated run: those appear where what they are is already said, so a
  // second mark would be decoration.
  return <Message className="m-agent-icon" />
}

/**
 * The logo for an ACP agent profile, used in pickers, settings, and assistant
 * avatars where a hosted agent reports a non-standard model id such as `"default"`.
 */
export function HostedAgentGlyph({ size = 18, builtinKind }: { size?: number; builtinKind?: AcpBuiltinKind | null }) {
  if (builtinKind === 'antigravity') return <AntigravityColor size={size} aria-hidden />
  if (builtinKind === 'claude_code') return <ClaudeCodeColor size={size} aria-hidden />
  return <SquareTerminal width={size} height={size} className="m-agent-icon" aria-hidden />
}

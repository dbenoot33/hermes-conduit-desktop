/** The settings window cannot keep a pointer on another app while Run is clicked.
 * Never send that moving target back for live execution from this surface. */
export function canRunTalkPreview(preview: Record<string, unknown>): boolean {
  return preview.ok === true && preview.route === 'instant' && preview.mode === 'dry-run' &&
    Array.isArray(preview.steps) && preview.steps.length > 0 && preview.steps.every(step =>
      (step?.verdict === 'allow' || step?.verdict === 'confirm') && typeof step.action?.action === 'string' &&
      !['click', 'double_click', 'right_click'].includes(step.action.action))
}

/** Opens the open chat's menu: the pane's own on a wide window, the header's on a phone (and on a build whose lone chat had a header). */
export async function openChatMenu(page) {
  // The pane's trigger shows on hover, which a headless capture has no media for.
  await page.locator('[data-chat-pane-menu-trigger], [data-more-menu]').locator('visible=true').first().click({ force: true })
}

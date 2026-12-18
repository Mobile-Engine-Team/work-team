import React, { useEffect, useSyncExternalStore } from 'react'
import { HashRouter, Routes, Route, Navigate } from 'react-router-dom'
import TeamPage from './views/team/team-page'
import PersonalOfficePage from './views/personal/personal-office'
import { takeRememberedTeamRoute } from './views/workbench/team-route'
import personalOfficeStyles from './views/personal/personal-office.css?inline'
import libraryStyles from './views/library/library.css?inline'
import { Tasks } from './views/team/tasks-page'
import { TeamInbox } from './views/team/inbox'
import { SquadsPage } from './views/team/squads'
import { AutoTasksPage } from './views/team/auto-tasks/page'
import { TeamSettings } from './views/team/team-settings'
import { AgentChat } from './views/team/agent-chat'
import { SpacePage } from './views/team/space'
import { Pages } from './views/pages'
import { PAGE_SLOT } from './contract'
import projectDesk from './views/team/project-desk.css?inline'
import board from './views/team/task-board.css?inline'
import filesStyles from './views/team/files.css?inline'
import roomStyles from './views/team/room.css?inline'
import runtimeStyles from './views/team/runtime-directory.css?inline'
import directoryStyles from './views/team/directory.css?inline'
import xyflowStyles from '@xyflow/react/dist/style.css?inline'
import spaceStyles from './views/team/space-overview.css?inline'
import managementStyles from "./views/team/team-management.css?inline"
import noticeStyles from "./views/team/notification-center.css?inline"
import inboxStyles from "./views/team/inbox.css?inline"
import homeStyles from './views/workbench/home.css?inline'
import experienceGuideStyles from './views/workbench/experience-guide.css?inline'
import agentChatStyles from './views/team/agent-chat.css?inline'
import resizeStyles from './views/workbench/sidebar-resize.css?inline'
import v3Shell from './views/team/v3-shell.css?inline'
import sheet from './views/shell.css?inline'
import baseStyles from '@/app/index.css?inline'
import teamStyles from './views/team/team.css?inline'
import projectStyles from './views/team/projects.css?inline'
import workbenchStyles from './views/workbench/workbench.css?inline'
import dynamicStyles from './views/workbench/dynamic.css?inline'
import surfaceStyles from './views/workbench/a2ui.css?inline'
import playgroundGlobals from './playground-a2ui/styles/surface-tokens.css?inline'
import playgroundDesignSystems from './playground-a2ui/design-systems/design-systems.css?inline'
import playgroundMotion from './playground-a2ui/styles/motion.css?inline'
import playgroundRenderers from './playground-a2ui/catalog/renderers/renderers.css?inline'
import playgroundComponents from './views/workbench/playground/components.css?inline'
import conversationComposerStyles from './views/team/conversation-composer.css?inline'
import conversationPreviewStyles from './views/workbench/conversation-view-preview.css?inline'
import emojiPickerStyles from './views/team/emoji-picker.css?inline'
import activeModeStyles from './views/team/active-mode.css?inline'

// Page plugins share the router, query cache and business context of this root.
export { queryOptions, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
export { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
export { teamApi, teamServer, text, useTeam, useTeamQuery, useTeamAction } from './views/team/client'
export { api, getApi, ApiError, dispatchReasonCode, errorCode } from '@multica/core/api'

const builtinPages = new Map([
  ['tasks', Tasks], ['inbox', TeamInbox], ['squads', SquadsPage],
  ['auto-tasks', AutoTasksPage],
  ['agent-chat', AgentChat], ['settings', SpacePage],
  ['runtime', () => <TeamSettings section="runtime" />],
  ['agents', () => <TeamSettings section="agents" />],
])

function renderBuiltinPage(key, props) {
  const Page = builtinPages.get(key)
  return Page ? <Page {...props} /> : null
}

function Workbench({ renderSlot, pageStore }) {
  const entries = useSyncExternalStore(pageStore.subscribe, pageStore.snapshot)
  const assembly = {
    entries: new Set(entries.map(entry => entry.options.key)),
    renderPage: (key, props) => renderSlot(PAGE_SLOT, { ...props, renderBuiltinPage }, { entryKey: key }),
  }
  // Host DSH web-app can drop pathname onto /session after some navigations
  // (e.g. join-team). Intentional 个人办公 uses hash #/personal with pathname "/".
  // Bounce host /session back to the remembered team hash app.
  useEffect(() => {
    const path = window.location.pathname || '/'
    if (!/^\/(session(?:\/|$)|workspace\/[^/]+\/session(?:\/|$))/.test(path)) return
    const restore = takeRememberedTeamRoute() || '/team'
    const next = new URL(window.location.href)
    next.pathname = '/'
    next.hash = '#' + restore
    window.location.replace(next.toString())
  }, [])
  return <Pages.Provider value={assembly}><HashRouter>
    <div className="mw-mac-top-base titlebar-drag pointer-events-auto fixed inset-x-0 top-0 z-[24] h-8 bg-[var(--mw-home-page)]" />
    <div className="team-pilot-shell"><div className="team-pilot-main">
      <Routes>
        <Route path="/personal" element={<PersonalOfficePage />} />
        <Route path="/personal/*" element={<PersonalOfficePage />} />
        <Route path="/team" element={<TeamPage showInvitationNotifications />} />
        <Route path="/team/:slug" element={<TeamPage showInvitationNotifications />} />
        <Route path="/team/:slug/issue/:issueId" element={<TeamPage showInvitationNotifications />} />
        <Route path="*" element={<Navigate to="/team" replace />} />
      </Routes>
    </div></div>
  </HashRouter></Pages.Provider>
}

export const inject = ['slots']
export function apply(ctx) {
  const root = document.documentElement
  const previousLanguage = root.lang
  const previousTitle = document.title
  const classes = ['openwork-electron', 'openwork-platform-mac'].filter(name => !root.classList.contains(name))
  root.classList.add(...classes)
  const forceLight = () => {
    if (root.classList.contains('dark')) root.classList.remove('dark')
    if (root.dataset.theme !== 'light') root.dataset.theme = 'light'
    if (root.dataset.mwTheme !== 'light') root.dataset.mwTheme = 'light'
    root.style.colorScheme = 'light'
  }
  forceLight()
  const themeObserver = new MutationObserver(forceLight)
  themeObserver.observe(root, {attributes:true, attributeFilter:['class','data-theme','data-mw-theme']})
  root.lang = 'zh-CN'
  document.title = '团队工作台'
  const style = document.createElement('style')
  style.textContent = [baseStyles, surfaceStyles, playgroundGlobals, playgroundDesignSystems, playgroundMotion, playgroundRenderers, playgroundComponents, dynamicStyles, workbenchStyles, projectStyles, teamStyles, sheet, projectDesk, board, v3Shell, directoryStyles, xyflowStyles, spaceStyles, resizeStyles, homeStyles, experienceGuideStyles, agentChatStyles, noticeStyles, inboxStyles, managementStyles, roomStyles, runtimeStyles, filesStyles, conversationComposerStyles, conversationPreviewStyles, emojiPickerStyles, activeModeStyles, personalOfficeStyles, libraryStyles].join('\n')
  document.head.append(style)
  ctx.effect(() => () => {
    themeObserver.disconnect()
    style.remove()
    root.classList.remove(...classes)
    root.lang = previousLanguage
    document.title = previousTitle
  })
  const pageStore = {
    subscribe: notify => ctx.slots.subscribe(PAGE_SLOT, notify),
    snapshot: () => ctx.slots.entries(PAGE_SLOT),
  }
  ctx.slots.register({
    name: 'root', priority: -100, children: { [PAGE_SLOT]: { kind: 'keyed', scope: 'root' } },
    inject: () => ({ pageStore }),
  }, Workbench)
}
export * from './views/team/ui'

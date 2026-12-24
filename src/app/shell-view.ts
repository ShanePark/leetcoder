import { shortcutLabel } from '../shortcuts'
import { AI_PROVIDERS, AI_PROVIDER_NAMES } from './ai-providers'

export interface ShellViewOptions {
  appVersion: string
  macPlatform: boolean
  minSidebarWidth: number
  maxSidebarWidth: number
  minBottomPanelHeight: number
  maxBottomPanelHeight: number
  minGitFileListWidth: number
  maxGitFileListWidth: number
}

function aiProviderCard(provider: 'anthropic' | 'openai'): string {
  const openai = provider === 'openai'
  const suffix = openai ? '-openai' : ''
  const name = AI_PROVIDER_NAMES[provider]
  const keysUrl = openai ? 'https://platform.openai.com/api-keys' : 'https://platform.claude.com/settings/keys'
  return `
    <section class="llm-provider-card" data-provider="${provider}" aria-labelledby="llm-provider-title${suffix}">
      <div class="llm-provider-summary">
        <div class="llm-provider-identity">
          <h4 id="llm-provider-title${suffix}" class="llm-provider-name">${name}</h4>
          <p id="llm-key-status${suffix}" class="llm-key-status" role="status">Checking connection…</p>
        </div>
        <div class="llm-provider-buttons">
          <button id="llm-connect-key${suffix}" class="secondary-button" type="button" hidden>Connect</button>
          <button id="llm-test-key${suffix}" class="secondary-button" type="button" hidden>Test connection</button>
          <button id="llm-replace-key${suffix}" class="text-button" type="button" hidden>Replace</button>
          <button id="llm-clear-key${suffix}" class="text-button llm-remove-key" type="button" hidden>Remove</button>
          <a id="llm-keys-link${suffix}" class="llm-link" href="${keysUrl}" target="_blank" rel="noreferrer noopener">Get API key</a>
        </div>
      </div>
      <div id="llm-key-entry${suffix}" class="llm-key-entry" hidden>
        <label class="sr-only" for="llm-api-key${suffix}">${name} API key</label>
        <div class="llm-key-row">
          <div class="llm-key-field">
            <input id="llm-api-key${suffix}" class="rename-file-input" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="llm-key-note${suffix}">
            <button id="llm-toggle-key${suffix}" class="icon-button llm-key-toggle" type="button" aria-label="Show API key" aria-pressed="false" title="Show API key"></button>
          </div>
          <button id="llm-save-key${suffix}" class="primary-button" type="button">Save key</button>
          <button id="llm-cancel-replace-key${suffix}" class="text-button" type="button" hidden>Cancel</button>
        </div>
      </div>
      <p id="llm-key-message${suffix}" class="llm-message" role="status" aria-live="polite" hidden></p>
      <p id="llm-key-note${suffix}" class="shortcuts-note" hidden>Stored in a local file readable by your account.</p>
    </section>
  `
}

function aiTestModelRow(provider: 'anthropic' | 'openai'): string {
  const suffix = provider === 'openai' ? '-openai' : ''
  const name = AI_PROVIDER_NAMES[provider]
  return `
    <li class="llm-priority-provider" data-llm-priority-provider="${provider}" hidden>
      <div class="llm-priority-handle" data-llm-priority-handle="${provider}">
        <span class="llm-priority-grip" data-llm-priority-grip="${provider}" aria-hidden="true" hidden></span>
        <span class="llm-priority-name">${name}</span>
      </div>
      <div class="llm-priority-model">
        <select id="llm-model-select${suffix}" class="rename-file-input llm-model-select" aria-label="${name} test generation model"></select>
        <div id="llm-model-notes${suffix}" class="llm-notes" role="status" aria-live="polite"></div>
      </div>
      <button class="llm-priority-move" type="button" data-llm-priority-move="${provider}" aria-label="Move ${name}" hidden></button>
    </li>
  `
}

export function renderShellView(root: HTMLElement, options: ShellViewOptions): void {
  const label = (id: string): string => shortcutLabel(id, options.macPlatform)
  root.innerHTML = `
    <div class="app-shell">
      <header class="app-header">
        <div class="app-header-start">
          <button id="app-menu-button" class="icon-button app-menu-button" type="button" aria-label="Open application menu" aria-haspopup="menu" aria-expanded="false" title="Application menu"></button>
          <button id="sidebar-toggle" class="icon-button sidebar-toggle-button" type="button" aria-controls="sidebar" aria-pressed="true" aria-label="Problems" title="Problems (${label('show-problems-tab')})"></button>
          <button id="choose-repository" class="repo-chip" type="button">
            <span id="repo-path" class="repo-chip-label">Choose repository</span>
          </button>
          <button id="update-button" class="icon-button update-button" type="button" aria-label="Update leetcoder" hidden></button>
        </div>
        <div id="daily-header" class="daily-header" role="group" aria-label="Today's problem"></div>
      </header>
      <main class="workspace">
        <aside id="sidebar" class="sidebar" aria-label="Problems and description">
          <div class="sidebar-tabs">
            <div class="sidebar-tab-list" role="tablist" aria-label="Sidebar">
              <button id="sidebar-problems-tab" class="sidebar-tab keytip-anchor is-active" type="button" role="tab" aria-selected="true" aria-controls="sidebar-problems-panel" tabindex="0"><span class="sidebar-tab-label">Problems</span><span id="file-count" class="sidebar-tab-count"></span><span class="keytip" aria-hidden="true">${label('show-problems-tab')}</span></button>
              <button id="sidebar-description-tab" class="sidebar-tab keytip-anchor" type="button" role="tab" aria-selected="false" aria-controls="sidebar-description-panel" tabindex="-1"><span class="sidebar-tab-label">Description</span><span class="keytip" aria-hidden="true">${label('show-description-tab')}</span></button>
            </div>
          </div>
          <section id="sidebar-problems-panel" class="sidebar-panel" role="tabpanel" aria-labelledby="sidebar-problems-tab">
            <div class="file-search">
              <label class="sr-only" for="file-search">Search filenames and project contents</label>
              <div class="file-search-field">
                <span id="file-search-icon" aria-hidden="true"></span>
                <input id="file-search" type="search" placeholder="Search" autocomplete="off" spellcheck="false" title="Search filenames and project contents (${shortcutLabel('search-project', options.macPlatform)})">
              </div>
            </div>
            <div id="file-results-viewport" class="file-results-viewport">
              <div id="file-list" class="file-list"></div>
              <div id="project-content-search-results" class="project-content-search-results"></div>
            </div>
          </section>
          <section id="sidebar-description-panel" class="sidebar-panel" role="tabpanel" aria-labelledby="sidebar-description-tab" hidden>
            <div id="daily-description" class="daily-description"></div>
          </section>
        </aside>

        <div
          id="sidebar-splitter"
          class="sidebar-splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize problem files pane"
          aria-valuemin="${options.minSidebarWidth}"
          aria-valuemax="${options.maxSidebarWidth}"
          tabindex="0"
        ><span aria-hidden="true"></span></div>

        <section class="editor-column" aria-label="Code editor">
          <section class="code-card">
            <div class="file-tabs-shell is-empty">
              <nav id="file-tabs" class="file-tabs" role="tablist" aria-label="Open files"></nav>
              <div class="code-toolbar-actions">
                <span id="save-status" class="save-status" aria-live="polite"></span>
                <button id="ai-review-code" class="ai-action-button" type="button" aria-label="Review code with AI" title="Review code with AI" aria-busy="false" hidden disabled></button>
                <button id="ai-generate-tests" class="ai-action-button" type="button" aria-label="Generate tests with AI" aria-busy="false" hidden disabled></button>
              </div>
            </div>
            <div class="editor-host" id="editor-host" aria-label="Java source editor">
              <div id="editor" class="editor"></div>
              <div id="editor-empty" class="editor-empty"></div>
            </div>
          </section>
        </section>
      </main>

      <section id="bottom-panel" class="bottom-panel" aria-label="Run results, review, and Git">
        <div
          id="bottom-panel-resize-handle"
          class="bottom-panel-resize-handle"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize bottom panel"
          aria-valuemin="${options.minBottomPanelHeight}"
          aria-valuemax="${options.maxBottomPanelHeight}"
          tabindex="0"
        ><span aria-hidden="true"></span></div>
        <div class="bottom-panel-tabs">
          <div class="bottom-panel-tab-list" role="tablist" aria-label="Bottom panel">
            <button id="tests-tab" class="bottom-panel-tab is-active" type="button" role="tab" aria-selected="true" aria-controls="tests-panel" tabindex="0">Tests<span id="tests-tab-indicator" class="bottom-panel-tab-spinner" role="img" aria-label="Tests are running" title="Tests are running" hidden></span><span class="keytip" aria-hidden="true">${label('show-tests-panel')}</span></button>
            <button id="review-tab" class="bottom-panel-tab" type="button" role="tab" aria-selected="false" aria-controls="review-panel" tabindex="-1">AI</button>
            <button id="git-tab" class="bottom-panel-tab" type="button" role="tab" aria-selected="false" aria-controls="git-panel" tabindex="-1">Git<span id="git-tab-indicator" class="bottom-panel-tab-indicator" role="img" aria-label="Uncommitted or unpushed changes" title="Uncommitted or unpushed changes" hidden></span><span class="keytip" aria-hidden="true">${label('show-git-panel')}</span></button>
          </div>
          <div class="bottom-panel-actions" role="group" aria-label="Test actions">
            <button id="run-selected-test" class="secondary-button" type="button"><span id="run-selected-label">Run selected</span> <kbd id="run-selected-shortcut">${label('run-test-at-cursor')}</kbd></button>
            <button id="run-test" class="primary-button" type="button"><span id="run-label">Run</span> <kbd id="run-shortcut">${label('run-test')}</kbd></button>
          </div>
        </div>
        <section id="tests-panel" class="tests-panel" role="tabpanel" aria-labelledby="tests-tab" aria-busy="false">
          <div id="test-body" class="test-body"></div>
        </section>
        <section id="review-panel" class="review-panel" role="tabpanel" aria-labelledby="review-tab" hidden>
          <div id="review-body" class="review-body"></div>
          <form id="review-follow-up-form" class="review-follow-up-bar">
            <label class="sr-only" for="review-follow-up-input">Follow-up question</label>
            <textarea id="review-follow-up-input" rows="1" maxlength="4000" spellcheck="false" disabled></textarea>
            <button id="review-follow-up-send" class="primary-button" type="submit" disabled>Send</button>
          </form>
        </section>
        <section id="git-panel" class="git-panel" role="tabpanel" aria-labelledby="git-tab" hidden>
          <div class="git-toolbar">
            <div class="git-heading">
              <span id="git-branch-icon" class="git-branch-icon" aria-hidden="true"></span>
              <input id="git-select-all-checkbox" class="git-file-checkbox" type="checkbox" aria-label="Select all changed files">
              <span class="git-heading-label">Changes</span>
              <span id="git-file-count" class="git-count"></span>
              <span id="git-branch" class="git-branch-name"></span>
            </div>
            <div class="git-actions">
              <button id="git-select-all" class="text-button" type="button">Select all</button>
              <button id="git-select-none" class="text-button" type="button">Clear</button>
            </div>
          </div>
          <div id="git-status" class="git-status" role="status" aria-live="polite" hidden></div>
          <div class="git-workspace">
            <div id="git-file-list" class="git-file-list" tabindex="-1" aria-label="Changed files"></div>
            <div
              id="git-splitter"
              class="git-splitter"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize changed files pane"
              aria-valuemin="${options.minGitFileListWidth}"
              aria-valuemax="${options.maxGitFileListWidth}"
              tabindex="0"
            ><span aria-hidden="true"></span></div>
            <div class="git-diff-pane">
              <div class="git-diff-heading">
                <span id="git-diff-file" class="git-diff-file">Select a file</span>
                <span id="git-diff-state" class="git-diff-state"></span>
              </div>
              <div id="git-diff" class="git-diff" aria-label="Unified diff"></div>
            </div>
          </div>
          <div class="git-commit-bar">
            <label class="sr-only" for="git-commit-message">Commit message</label>
            <input id="git-commit-message" type="text" autocomplete="off" spellcheck="false">
            <button id="git-commit" class="secondary-button" type="button">Commit <kbd id="git-commit-shortcut">${label('git-commit')}</kbd></button>
            <button id="git-commit-push" class="primary-button" type="button">Commit &amp; Push <kbd id="git-commit-push-shortcut">${label('git-commit-push')}</kbd></button>
          </div>
        </section>
      </section>
      <div id="update-status" class="update-status" hidden>
        <span id="update-status-icon" class="update-status-icon" aria-hidden="true"></span>
        <span id="update-status-message" class="update-status-message" role="status" aria-live="polite" aria-atomic="true"></span>
        <span id="update-status-progress" class="update-status-progress" hidden>
          <span id="update-status-bar" class="update-status-bar" role="progressbar" aria-label="Update build progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span id="update-status-bar-fill" class="update-status-bar-fill"></span></span>
          <span id="update-status-estimate" class="update-status-estimate" hidden></span>
        </span>
        <span id="update-status-detail" class="update-status-detail"></span>
        <time id="update-status-elapsed" class="update-status-elapsed" hidden></time>
        <button id="update-status-restart" class="primary-button update-status-restart" type="button" aria-label="Restart to update" hidden>Restart</button>
        <button id="update-status-dismiss" class="icon-button update-status-dismiss" type="button" aria-label="Dismiss update error" title="Dismiss" hidden></button>
      </div>
      <div id="toast-stack" class="toast-stack" role="status" aria-live="polite"></div>
      <div id="app-menu" class="app-menu" role="menu" aria-label="Application menu" hidden>
        <button id="update-menu-action" class="app-menu-item app-menu-item-update" type="button" role="menuitem" hidden>
          <span id="update-menu-icon" class="app-menu-icon" aria-hidden="true"></span>
          <span id="update-menu-label" class="app-menu-item-label">Update leetcoder</span>
          <span id="update-menu-detail" class="app-menu-item-detail">Build in background</span>
        </button>
        <button id="settings-menu-action" class="app-menu-item" type="button" role="menuitem">
          <span id="settings-menu-icon" class="app-menu-icon" aria-hidden="true"></span>
          <span class="app-menu-item-label">Settings</span>
          <span id="settings-menu-shortcut" class="app-menu-item-detail" aria-hidden="true"></span>
        </button>
        <button id="about-menu-action" class="app-menu-item" type="button" role="menuitem">
          <span id="about-menu-icon" class="app-menu-icon" aria-hidden="true"></span>
          <span class="app-menu-item-label">About leetcoder</span>
        </button>
        <div class="app-menu-divider" role="separator"></div>
        <button id="exit-menu-action" class="app-menu-item app-menu-item-danger" type="button" role="menuitem">
          <span id="exit-menu-icon" class="app-menu-icon" aria-hidden="true"></span>
          <span class="app-menu-item-label">Exit</span>
        </button>
      </div>
      <div id="file-context-menu" class="file-context-menu" role="menu" aria-label="File actions" hidden>
        <button id="duplicate-file-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">
          <span id="duplicate-file-label">Duplicate</span>
        </button>
        <button id="rename-file-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">
          <span id="rename-file-label">Rename</span>
        </button>
        <button id="delete-file-action" class="file-context-menu-item" type="button" role="menuitem">
          <span id="delete-file-label">Delete</span>
        </button>
      </div>
      <div id="git-context-menu" class="file-context-menu git-context-menu" role="menu" aria-label="Git file actions" hidden>
        <button id="git-discard-action" class="file-context-menu-item" type="button" role="menuitem">
          Discard Changes
        </button>
        <button id="git-show-file-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">
          Show in File Manager
        </button>
      </div>
      <div id="editor-context-menu" class="file-context-menu editor-context-menu" role="menu" aria-label="Code actions" tabindex="-1" hidden>
        <button id="editor-context-actions-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">Show Context Actions</button>
        <div class="editor-context-menu-separator" role="separator"></div>
        <button id="editor-cut-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">Cut</button>
        <button id="editor-copy-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">Copy</button>
        <button id="editor-paste-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">Paste</button>
        <button id="editor-select-all-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">Select All</button>
        <div class="editor-context-menu-separator" role="separator"></div>
        <button id="editor-rename-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">Rename</button>
        <button id="editor-run-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">Run All Tests</button>
        <button id="editor-duplicate-action" class="file-context-menu-item file-context-menu-item-neutral" type="button" role="menuitem">Duplicate Code</button>
        <div class="editor-context-menu-separator" role="separator"></div>
        <button id="editor-discard-action" class="file-context-menu-item" type="button" role="menuitem">Discard Changes</button>
        <button id="editor-delete-action" class="file-context-menu-item" type="button" role="menuitem">Delete File</button>
      </div>
      <div id="rename-file-dialog" class="dialog-backdrop" hidden>
        <form id="rename-file-form" class="rename-file-dialog" role="dialog" aria-modal="true" aria-labelledby="rename-file-title">
          <h2 id="rename-file-title" class="rename-file-title">Rename file</h2>
          <label class="rename-file-label" for="rename-file-input">New filename</label>
          <input id="rename-file-input" class="rename-file-input" type="text" autocomplete="off" spellcheck="false">
          <div class="rename-file-actions">
            <button id="cancel-rename-file" class="text-button" type="button">Cancel</button>
            <button id="confirm-rename-file" class="primary-button" type="submit">Rename</button>
          </div>
        </form>
      </div>
      <div id="settings-dialog" class="dialog-backdrop" hidden>
        <form id="settings-form" class="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
          <div class="settings-header">
            <div>
              <h2 id="settings-title" class="settings-title">Settings</h2>
              <p class="settings-subtitle">Configure your editor workspace.</p>
            </div>
          </div>
          <div class="settings-layout">
            <nav class="settings-nav" aria-label="Settings sections" role="tablist" aria-orientation="vertical">
              <button id="settings-appearance-nav" class="settings-nav-item" type="button" role="tab" aria-controls="settings-appearance-panel">Appearance</button>
              <button id="settings-keymap-nav" class="settings-nav-item" type="button" role="tab" aria-controls="settings-keymap-panel">Keymap</button>
              <button id="settings-llm-nav" class="settings-nav-item" type="button" role="tab" aria-controls="settings-llm-panel">AI</button>
            </nav>
            <div class="settings-content">
              <section id="settings-appearance-panel" class="settings-panel" role="tabpanel" aria-labelledby="settings-appearance-nav">
                <fieldset class="settings-theme-fieldset">
                  <legend class="settings-section-title">Appearance</legend>
                  <p class="settings-description">Choose how leetcoder follows your display theme.</p>
                  <div class="settings-theme-options">
                    <label class="settings-theme-option">
                      <input type="radio" name="theme-mode" value="system">
                      <span class="settings-theme-preview settings-theme-preview-system" aria-hidden="true"></span>
                      <span class="settings-theme-option-copy"><strong>System</strong><small>Follow your device</small></span>
                    </label>
                    <label class="settings-theme-option">
                      <input type="radio" name="theme-mode" value="dark">
                      <span class="settings-theme-preview" aria-hidden="true"></span>
                      <span class="settings-theme-option-copy"><strong>Dark</strong><small>Easy on the eyes</small></span>
                    </label>
                    <label class="settings-theme-option">
                      <input type="radio" name="theme-mode" value="light">
                      <span class="settings-theme-preview settings-theme-preview-light" aria-hidden="true"></span>
                      <span class="settings-theme-option-copy"><strong>Light</strong><small>Bright and clear</small></span>
                    </label>
                  </div>
                </fieldset>
              </section>
              <section id="settings-keymap-panel" class="settings-panel" role="tabpanel" aria-labelledby="settings-keymap-nav" hidden>
                <div class="settings-panel-heading">
                  <h3 class="settings-panel-title">Keyboard shortcuts</h3>
                  <p class="settings-description">Reference for the shortcuts available in leetcoder.</p>
                </div>
                <div class="shortcuts-toolbar">
                  <div class="shortcuts-platform-tabs" role="tablist" aria-label="Operating system">
                    <button id="shortcuts-linux-tab" class="shortcuts-platform-tab" type="button" role="tab" aria-controls="shortcuts-body">Linux</button>
                    <button id="shortcuts-macos-tab" class="shortcuts-platform-tab" type="button" role="tab" aria-controls="shortcuts-body">macOS</button>
                  </div>
                  <label class="sr-only" for="shortcuts-search">Search shortcuts by action or key</label>
                  <div class="file-search-field shortcuts-search-field">
                    <span id="shortcuts-search-icon" aria-hidden="true"></span>
                    <input id="shortcuts-search" type="search" placeholder="Search by action or key" autocomplete="off" spellcheck="false" aria-controls="shortcuts-body">
                  </div>
                </div>
                <div id="shortcuts-body" class="shortcuts-body" role="tabpanel"></div>
                <p class="shortcuts-note">Commands use Alt on Linux and Cmd on macOS. Linux also accepts Ctrl where it is the usual key, such as Ctrl+C and Ctrl+,.</p>
              </section>
              <section id="settings-llm-panel" class="settings-panel llm-settings-panel" role="tabpanel" aria-labelledby="settings-llm-nav" hidden>
                <div class="llm-ai-heading">
                  <h3 class="settings-panel-title">AI</h3>
                  <div class="shortcuts-platform-tabs" role="tablist" aria-label="AI sections">
                    <button id="llm-settings-tab" class="shortcuts-platform-tab is-active" type="button" role="tab" aria-controls="llm-settings-content" aria-selected="true">Settings</button>
                    <button id="llm-usage-tab" class="shortcuts-platform-tab" type="button" role="tab" aria-controls="llm-usage-content" aria-selected="false" tabindex="-1">Usage</button>
                  </div>
                </div>
                <div id="llm-settings-content" class="llm-ai-content llm-ai-overview" role="tabpanel" aria-labelledby="llm-settings-tab">
                  <div id="llm-ai-preferences" class="llm-preferences">
                    <section class="llm-settings-section" aria-labelledby="llm-model-title">
                      <div class="llm-generation-heading">
                        <h4 id="llm-model-title" class="shortcuts-group-title">Test generation</h4>
                        <button id="llm-refresh-models" class="secondary-button" type="button">Refresh</button>
                      </div>
                      <div id="llm-model-status" class="llm-notes" role="status" aria-live="polite"></div>
                      <div id="llm-provider-priority" class="llm-priority" hidden>
                        <p class="llm-priority-hint">The first available provider generates tests. Drag a name or use the arrows.</p>
                        <ol id="llm-provider-priority-list" class="llm-priority-list" aria-label="Provider priority">
                          ${AI_PROVIDERS.map(aiTestModelRow).join('')}
                        </ol>
                        <p id="llm-provider-priority-status" class="sr-only" role="status" aria-live="polite"></p>
                      </div>
                    </section>
                    <div class="llm-preference-line">
                      <label id="llm-language-title" class="llm-preference-label" for="llm-language-select">Review language</label>
                      <select id="llm-language-select" class="rename-file-input llm-model-select">
                        <option value="english">English</option>
                        <option value="korean" lang="ko">한국어</option>
                      </select>
                    </div>
                  </div>
                  <section id="llm-key-management" class="llm-key-management" aria-labelledby="llm-key-management-title">
                    <h4 id="llm-key-management-title" class="shortcuts-group-title">API keys</h4>
                    <div class="llm-providers" aria-label="AI providers">
                      ${AI_PROVIDERS.map(aiProviderCard).join('')}
                    </div>
                  </section>
                </div>
                <div id="llm-usage-content" class="llm-ai-content" role="tabpanel" aria-labelledby="llm-usage-tab" hidden>
                  <section class="llm-settings-section llm-usage-section" aria-labelledby="llm-usage-title">
                    <h4 id="llm-usage-title" class="sr-only">Usage</h4>
                    <div class="llm-usage-heading">
                      <div id="llm-usage-controls" class="llm-usage-controls" hidden>
                        <div class="shortcuts-platform-tabs" role="tablist" aria-label="Usage period">
                          <button id="llm-usage-day-tab" class="shortcuts-platform-tab" type="button" role="tab" aria-controls="llm-usage-body">Day</button>
                          <button id="llm-usage-week-tab" class="shortcuts-platform-tab" type="button" role="tab" aria-controls="llm-usage-body">Week</button>
                        </div>
                        <span id="llm-usage-all-time" class="llm-usage-all-time"></span>
                      </div>
                      <div class="llm-billing-links" aria-label="Provider usage dashboards">
                        <a id="llm-console-link" class="llm-link" href="https://platform.claude.com/usage" target="_blank" rel="noreferrer noopener" aria-label="Claude usage dashboard">Claude ↗</a>
                        <a id="llm-console-link-openai" class="llm-link" href="https://platform.openai.com/usage" target="_blank" rel="noreferrer noopener" aria-label="OpenAI usage dashboard">OpenAI ↗</a>
                      </div>
                    </div>
                    <div id="llm-usage-body" class="llm-usage-body" role="tabpanel"></div>
                  </section>
                </div>
              </section>
            </div>
          </div>
          <div class="settings-actions">
            <button id="close-settings" class="text-button" type="button">Close</button>
          </div>
        </form>
      </div>
      <div id="clear-llm-key-dialog" class="dialog-backdrop" hidden>
        <form id="clear-llm-key-form" class="discard-git-dialog" role="dialog" aria-modal="true" aria-labelledby="clear-llm-key-title" aria-describedby="clear-llm-key-message">
          <h2 id="clear-llm-key-title" class="discard-git-title">Remove API key?</h2>
          <p id="clear-llm-key-message" class="discard-git-message">This deletes the saved key. Your model choice and usage history are kept.</p>
          <div class="discard-git-actions">
            <button id="cancel-clear-llm-key" class="text-button" type="button">Cancel</button>
            <button id="confirm-clear-llm-key" class="primary-button discard-git-confirm" type="submit">Remove Key</button>
          </div>
        </form>
      </div>
      <div id="about-dialog" class="dialog-backdrop" hidden>
        <div class="about-dialog" role="dialog" aria-modal="true" aria-labelledby="about-title">
          <h2 id="about-title" class="about-title">About leetcoder</h2>
          <p class="about-name">leetcoder <span class="about-version">${options.appVersion}</span></p>
          <p class="about-description">A focused LeetCode Java practice editor.</p>
          <p class="about-note">Built for the daily problem-solving workflow.</p>
          <div class="about-actions">
            <button id="close-about" class="text-button" type="button">Close</button>
          </div>
        </div>
      </div>
      <dialog id="commit-git-dialog" class="discard-git-dialog commit-git-dialog" aria-labelledby="commit-git-title" aria-describedby="commit-git-branch" hidden>
        <h2 id="commit-git-title" class="discard-git-title">Commit and push?</h2>
        <p id="commit-git-branch" class="discard-git-message"></p>
        <code id="commit-git-message" class="discard-git-path"></code>
        <code id="commit-git-paths" class="discard-git-path"></code>
        <div class="discard-git-actions">
          <button id="cancel-commit-git" class="text-button" type="button">Cancel <kbd id="cancel-commit-git-shortcut">${label('git-cancel-commit')}</kbd></button>
          <button id="confirm-commit-git" class="primary-button" type="button" autofocus><span id="confirm-commit-git-label">Commit &amp; Push</span> <kbd id="confirm-commit-git-shortcut">${label('git-confirm-commit')}</kbd></button>
        </div>
      </dialog>
      <div id="discard-git-dialog" class="dialog-backdrop" hidden>
        <form id="discard-git-form" class="discard-git-dialog" role="dialog" aria-modal="true" aria-labelledby="discard-git-title" aria-describedby="discard-git-message">
          <h2 id="discard-git-title" class="discard-git-title">Discard changes?</h2>
          <code id="discard-git-path" class="discard-git-path"></code>
          <p id="discard-git-message" class="discard-git-message"></p>
          <div class="discard-git-actions">
            <button id="cancel-discard-git" class="text-button" type="button">Cancel</button>
            <button id="confirm-discard-git" class="primary-button discard-git-confirm" type="submit">Discard Changes</button>
          </div>
        </form>
      </div>
      <div id="ai-case-dialog" class="dialog-backdrop" hidden>
        <form id="ai-case-form" class="rename-file-dialog ai-case-dialog" role="dialog" aria-modal="true" aria-labelledby="ai-case-title" aria-describedby="ai-case-message">
          <h2 id="ai-case-title" class="rename-file-title">Add failing case</h2>
          <p id="ai-case-message" class="discard-git-message">Paste a failed submission's inputs and Expected value, or paste or describe a time-limit case. It becomes a new test method in <code id="ai-case-file"></code>.</p>
          <label class="sr-only" for="ai-case-input">Failing case</label>
          <textarea id="ai-case-input" class="rename-file-input ai-case-input" rows="10" autocomplete="off" spellcheck="false" placeholder="nums =&#10;[2,7,11,15]&#10;target =&#10;9&#10;Expected&#10;[0,1]"></textarea>
          <div class="rename-file-actions">
            <button id="cancel-ai-case" class="text-button" type="button">Cancel</button>
            <button id="confirm-ai-case" class="primary-button" type="submit">Add Test</button>
          </div>
        </form>
      </div>
      <div id="ai-review-model-dialog" class="dialog-backdrop" hidden>
        <form id="ai-review-model-form" class="rename-file-dialog ai-review-model-dialog" role="dialog" aria-modal="true" aria-labelledby="ai-review-model-title" aria-describedby="ai-review-model-message ai-review-model-test-run">
          <h2 id="ai-review-model-title" class="rename-file-title">Review code</h2>
          <p id="ai-review-model-message" class="discard-git-message">Sends <code id="ai-review-model-file"></code> and the problem description to <span id="ai-review-model-provider">the model</span> for <span id="ai-review-model-purpose">a review</span>.</p>
          <p id="ai-review-model-test-run" class="ai-review-model-test-run" data-state="omitted"></p>
          <div id="ai-review-model-provider-tabs" class="ai-review-provider-tabs" role="tablist" aria-label="Model provider" hidden></div>
          <fieldset class="ai-review-model-fieldset">
            <legend class="sr-only">Model</legend>
            <div id="ai-review-model-list" class="ai-review-model-options"></div>
          </fieldset>
          <div class="rename-file-actions">
            <button id="cancel-ai-review-model" class="text-button" type="button">Cancel</button>
            <button id="confirm-ai-review-model" class="primary-button" type="submit">Review</button>
          </div>
        </form>
      </div>
      <div id="delete-file-dialog" class="dialog-backdrop" hidden>
        <form id="delete-file-form" class="discard-git-dialog delete-file-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-file-title" aria-describedby="delete-file-message">
          <h2 id="delete-file-title" class="discard-git-title">Delete file?</h2>
          <code id="delete-file-name" class="discard-git-path"></code>
          <p id="delete-file-message" class="discard-git-message">This permanently deletes this file. This cannot be undone.</p>
          <div class="discard-git-actions">
            <button id="cancel-delete-file" class="text-button" type="button">Cancel</button>
            <button id="confirm-delete-file" class="primary-button discard-git-confirm" type="submit">Delete</button>
          </div>
        </form>
      </div>
    </div>
    <div id="modal-root"></div>
  `
}

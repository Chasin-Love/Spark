/**
 * Manage all data-testid values in one place, a single source shared by UI components and E2E tests.
 * When adding a testid, add it in this file, and do not hard-code strings in components.
 * and each one needs a comment in Chinese
 */

// Login entry
/** The login trigger button at the top right */
export const TID_LOGIN_TRIGGER = "login-trigger";
/** The login action in the user menu */
export const TID_LOGIN_MENU_ITEM = "login-menu-item";
/** The button on the login page that switches to the API Key login method */
export const TID_LOGIN_USE_API_KEY_BUTTON = "login-use-api-key-button";
/** The button on the login page that switches the domestic/overseas login region */
export const TID_LOGIN_REGION_SWITCH = "login-region-switch";
/** The API Key login provider selection trigger */
export const TID_LOGIN_API_KEY_PROVIDER_TRIGGER = "login-api-key-provider-trigger";
/** An API Key login provider choice (the dynamic suffix is the provider choice) */
export const TID_LOGIN_API_KEY_PROVIDER_ITEM = "login-api-key-provider-item";
/** The API Key login key input box */
export const TID_LOGIN_API_KEY_INPUT = "login-api-key-input";
/** The API Key login continue button */
export const TID_LOGIN_API_KEY_CONTINUE_BUTTON = "login-api-key-continue-button";
/** The API Key login cancel button */
export const TID_LOGIN_API_KEY_CANCEL_BUTTON = "login-api-key-cancel-button";
/** The API Key login skip-for-now button */
export const TID_LOGIN_API_KEY_SKIP_BUTTON = "login-api-key-skip-button";
/** The API Key login error message */
export const TID_LOGIN_API_KEY_ERROR = "login-api-key-error";
/** The login button inside the OAuth popup */
export const TID_OAUTH_LOGIN_BUTTON = "oauth-login-button";
/** The OAuth popup cancel button */
export const TID_OAUTH_CANCEL = "oauth-cancel";
/** The copy-login-link button in the OAuth waiting state */
export const TID_OAUTH_COPY_LOGIN_LINK = "oauth-copy-login-link";
/** The OAuth error message text */
export const TID_OAUTH_ERROR = "oauth-error";

// App
/** The top navigation bar */
export const TID_APP_HEADER = "app-header";
/** The language switch button */
export const TID_LOCALE_TOGGLE = "locale-toggle";
/** The theme switch button */
export const TID_THEME_TOGGLE = "theme-toggle";
/** The sign-out button */
export const TID_LOGOUT_BUTTON = "logout-button";
/** The terminal show/hide toggle button */
export const TID_TERMINAL_TOGGLE = "terminal-toggle";
export const TID_SIDE_PANE_TOGGLE = "side-pane-toggle";
/** Side Pane full view: the enter/exit button, the conversation tab, the conversation host and the parts of the floating window */
export const TID_SIDE_PANE_FULL_VIEW_TOGGLE = "side-pane-full-view-toggle";
export const TID_SIDE_PANE_FULL_VIEW_CONVERSATION_TAB = "side-pane-full-view-conversation-tab";
export const TID_SIDE_PANE_FULL_VIEW_HOST = "side-pane-full-view-host";
export const TID_SIDE_PANE_FULL_VIEW_HEADER = "side-pane-full-view-floating-header";
export const TID_SIDE_PANE_FULL_VIEW_DRAWER = "side-pane-full-view-floating-drawer";
export const TID_SIDE_PANE_FULL_VIEW_EXPAND = "side-pane-full-view-floating-expand";
export const TID_SIDE_PANE_FULL_VIEW_RUNNING = "side-pane-full-view-floating-running";
export const TID_SIDE_PANE_FULL_VIEW_MINIMIZE = "side-pane-full-view-floating-minimize";
export const TID_SIDE_PANE_FULL_VIEW_HANDLE = "side-pane-full-view-floating-handle";
export const TID_SIDE_PANE_FULL_VIEW_BUBBLE = "side-pane-full-view-floating-bubble";
export const TID_SIDE_PANE_FULL_VIEW_ANSWER_BUBBLE = "side-pane-full-view-answer-bubble";
export const TID_SIDE_PANE_FULL_VIEW_ANSWER_BUBBLE_CLOSE =
  "side-pane-full-view-answer-bubble-close";
export const TID_SIDE_PANE_FULL_VIEW_MENU_OPEN_CONVERSATION =
  "side-pane-full-view-menu-open-conversation";
export const TID_SIDE_PANE_FULL_VIEW_MENU_MINIMIZE = "side-pane-full-view-menu-minimize";
/** The terminal panel close button */
export const TID_TERMINAL_CLOSE_BUTTON = "terminal-close-button";
/** The browser show/hide toggle button */
export const TID_BROWSER_TOGGLE = "browser-toggle";
/** The Git show/hide toggle button */
export const TID_GIT_TOGGLE = "git-toggle";
/** The browser panel container */
export const TID_BROWSER_PANE = "browser-pane";
/** The browser panel close button */
export const TID_BROWSER_CLOSE_BUTTON = "browser-close-button";
/** The Git panel container */
export const TID_GIT_PANE = "git-pane";
/** The Git panel close button */
export const TID_GIT_CLOSE_BUTTON = "git-close-button";
/** The main top entry for Git commit or push */
export const TID_GIT_ACTION_TRIGGER = "git-action-trigger";
/** The Git commit dialog */
export const TID_GIT_COMMIT_DIALOG = "git-commit-dialog";
/** The Git commit message input box */
export const TID_GIT_COMMIT_MESSAGE_INPUT = "git-commit-message-input";
/** The Git commit message generate button */
export const TID_GIT_COMMIT_GENERATE_BUTTON = "git-commit-generate-button";
/** The switch in the Git commit dialog to include unstaged changes */
export const TID_GIT_COMMIT_INCLUDE_UNSTAGED = "git-commit-include-unstaged";
/** The Command action list at the bottom of the Git commit dialog */
export const TID_GIT_COMMIT_ACTION_COMMAND = "git-commit-action-command";
/** An action item at the bottom of the Git commit dialog (the dynamic suffix is the action id) */
export const TID_GIT_COMMIT_ACTION_ITEM = "git-commit-action-item";
/** The browser address bar input box */
export const TID_BROWSER_ADDRESS_INPUT = "browser-address-input";
/** The browser back button */
export const TID_BROWSER_BACK_BUTTON = "browser-back-button";
/** The browser forward button */
export const TID_BROWSER_FORWARD_BUTTON = "browser-forward-button";
/** The browser refresh button */
export const TID_BROWSER_REFRESH_BUTTON = "browser-refresh-button";
/** The browser free-size mode button */
export const TID_BROWSER_RESPONSIVE_BUTTON = "browser-responsive-button";
/** The browser free-size viewport */
export const TID_BROWSER_RESPONSIVE_VIEWPORT = "browser-responsive-viewport";
/** The browser free-size top control bar */
export const TID_BROWSER_RESPONSIVE_TOOLBAR = "browser-responsive-toolbar";
/** The browser free-size width input box */
export const TID_BROWSER_RESPONSIVE_WIDTH_INPUT = "browser-responsive-width-input";
/** The browser free-size height input box */
export const TID_BROWSER_RESPONSIVE_HEIGHT_INPUT = "browser-responsive-height-input";
/** The browser free-size zoom selector */
export const TID_BROWSER_RESPONSIVE_ZOOM_SELECT = "browser-responsive-zoom-select";
export const TID_BROWSER_RESPONSIVE_PRESET_SELECT = "browser-responsive-preset-select";
export const TID_BROWSER_RESPONSIVE_PRESET_OPTION = "browser-responsive-preset-option";
/** A browser free-size zoom option (the dynamic suffix is the zoom value) */
export const TID_BROWSER_RESPONSIVE_ZOOM_OPTION = "browser-responsive-zoom-option";
/** The canvas placeholder after browser free-size zoom */
export const TID_BROWSER_RESPONSIVE_SCALED_FRAME = "browser-responsive-scaled-frame";
/** The browser free-size left drag bar */
export const TID_BROWSER_RESPONSIVE_RESIZE_LEFT = "browser-responsive-resize-left";
/** The browser free-size right drag bar */
export const TID_BROWSER_RESPONSIVE_RESIZE_WIDTH = "browser-responsive-resize-width";
/** The browser free-size top drag bar */
export const TID_BROWSER_RESPONSIVE_RESIZE_TOP = "browser-responsive-resize-top";
/** The browser free-size bottom drag bar */
export const TID_BROWSER_RESPONSIVE_RESIZE_HEIGHT = "browser-responsive-resize-height";
/** The browser free-size top-left drag area */
export const TID_BROWSER_RESPONSIVE_RESIZE_CORNER_TOP_LEFT =
  "browser-responsive-resize-corner-top-left";
/** The browser free-size top-right drag area */
export const TID_BROWSER_RESPONSIVE_RESIZE_CORNER_TOP_RIGHT =
  "browser-responsive-resize-corner-top-right";
/** The browser free-size bottom-left drag area */
export const TID_BROWSER_RESPONSIVE_RESIZE_CORNER_BOTTOM_LEFT =
  "browser-responsive-resize-corner-bottom-left";
/** The browser free-size bottom-right drag area */
export const TID_BROWSER_RESPONSIVE_RESIZE_CORNER = "browser-responsive-resize-corner";
/** The browser web element select button */
export const TID_BROWSER_ELEMENT_PICKER_BUTTON = "browser-element-picker-button";
/** The browser address bar more-actions button */
export const TID_BROWSER_MORE_BUTTON = "browser-more-button";
/** The browser open-in-default-browser menu item */
export const TID_BROWSER_OPEN_EXTERNAL_ITEM = "browser-open-external-item";
/** The browser open-devtools button */
export const TID_BROWSER_DEVTOOLS_BUTTON = "browser-devtools-button";
export const TID_BROWSER_EXPORT_PNG_ITEM = "browser-export-png-item";
export const TID_BROWSER_EXPORT_PDF_ITEM = "browser-export-pdf-item";
export const TID_BROWSER_SITE_SETTINGS_ITEM = "browser-site-settings-item";
/** Browser design mode (docs/browser-use/2026-11-03-browser-design-mode-spec.md) */
export const TID_BROWSER_DESIGN_TOOLBAR = "browser-design-toolbar";
export const TID_BROWSER_DESIGN_PANEL_BUTTON = "browser-design-panel-button";
export const TID_BROWSER_DESIGN_VARIANT_SELECT = "browser-design-variant-select";
export const TID_BROWSER_DESIGN_VARIANT_OPTION = "browser-design-variant-option";
export const TID_BROWSER_DESIGN_SLIDE_PREV = "browser-design-slide-prev";
export const TID_BROWSER_DESIGN_SLIDE_NEXT = "browser-design-slide-next";
export const TID_BROWSER_DESIGN_SLIDE_COUNTER = "browser-design-slide-counter";
/** The property panel on the right of the canvas; fields carry data-design-field (element property) or data-design-variable (page variable) */
export const TID_BROWSER_DESIGN_INSPECTOR = "browser-design-inspector";
export const TID_BROWSER_DESIGN_INSPECTOR_CLOSE = "browser-design-inspector-close";
export const TID_BROWSER_DESIGN_SELECT_PARENT = "browser-design-select-parent";
/** The row in the panel for "which file it writes back to / why it cannot write back" (data-writable) */
export const TID_BROWSER_DESIGN_SOURCE_STATUS = "browser-design-source-status";
/** The web element chip in the input box (data-count is the element count) */
export const TID_WEB_ELEMENT_CONTEXT_CHIP = "web-element-context-chip";
/** The browser web view */
export const TID_BROWSER_WEBVIEW = "browser-webview";
/** The recently visited list on the browser blank page */
export const TID_BROWSER_RECENT_VISITS = "browser-recent-visits";
/** The container of the built-in browser permission confirmation bar */
export const TID_BROWSER_PERMISSION_PROMPTS = "browser-permission-prompts";
/** The "allow this time only" button of the permission confirmation bar */
export const TID_BROWSER_PERMISSION_ALLOW_ONCE = "browser-permission-allow-once";
/** The "allow when visiting this site" button of the permission confirmation bar */
export const TID_BROWSER_PERMISSION_ALLOW_ALWAYS = "browser-permission-allow-always";
/** The "do not allow" button of the permission confirmation bar (deny this time, not remembered) */
export const TID_BROWSER_PERMISSION_DENY = "browser-permission-deny";
export const TID_BROWSER_PERMISSION_DISMISS = "browser-permission-dismiss";
/** The readable error state when a browser page fails to load */
export const TID_BROWSER_LOAD_ERROR = "browser-load-error";
/** The certificate bypass guidance inside the browser load-failure error state */
export const TID_BROWSER_LOAD_ERROR_CERT_HINT = "browser-load-error-cert-hint";
/** The preview panel container */
export const TID_PREVIEW_PANE = "preview-pane";
/** The preview panel close button */
export const TID_PREVIEW_CLOSE_BUTTON = "preview-close-button";
/** The preview panel previous-segment button */
export const TID_PREVIEW_PREV_BUTTON = "preview-prev-button";
/** The preview panel next-segment button */
export const TID_PREVIEW_NEXT_BUTTON = "preview-next-button";
/** The "view code" button in a tool call */
export const TID_TOOL_CODE_VIEWER_BUTTON = "tool-code-viewer-button";
/** The tool-call summary row trigger button (the dynamic suffix is toolId) */
export const TID_TOOL_SUMMARY_TRIGGER = "tool-summary-trigger";

// Terminal
/** The terminal container */
export const TID_TERMINAL = "terminal";

// SSHDialog
/** The trigger button that opens the SSH connection dialog */
export const TID_SSH_CONNECT_TRIGGER = "ssh-connect-trigger";
/** The SSH connection dialog container */
export const TID_SSH_DIALOG = "ssh-dialog";
/** Switch the remote connection method to SSH */
export const TID_REMOTE_KIND_SSH = "remote-kind-ssh";
/** Switch the remote connection method to Server */
export const TID_REMOTE_KIND_SERVER = "remote-kind-server";
/** Switch the remote connection method to WSL */
export const TID_REMOTE_KIND_WSL = "remote-kind-wsl";
/** Switch the remote connection method to Docker */
export const TID_REMOTE_KIND_DOCKER = "remote-kind-docker";
/** The SSH host address input box */
export const TID_SSH_HOST_INPUT = "ssh-host-input";
/** The SSH port number input box */
export const TID_SSH_PORT_INPUT = "ssh-port-input";
/** The SSH username input box */
export const TID_SSH_USERNAME_INPUT = "ssh-username-input";
/** The SSH config alias select box */
export const TID_SSH_CONFIG_ALIAS_SELECT = "ssh-config-alias-select";
/** The settings entry "Import from SSH config" button. */
export const TID_SSH_CONFIG_IMPORT = "remote-ssh-config-import";
/** The label for a linked SSH config Host. */
export const TID_SSH_CONFIG_ALIAS_CHIP = "remote-ssh-config-alias-chip";
/** The live target preview in the header of the new-connection form. */
export const TID_REMOTE_NEW_CONNECTION_PREVIEW = "remote-new-connection-preview";
/** The SSH password input box */
export const TID_SSH_PASSWORD_INPUT = "ssh-password-input";
/** The SSH private key path input box */
export const TID_SSH_PRIVATE_KEY_INPUT = "ssh-private-key-input";
/** SSH authentication method: password */
export const TID_SSH_AUTH_PASSWORD = "ssh-auth-password";
/** SSH authentication method: private key */
export const TID_SSH_AUTH_PRIVATE_KEY = "ssh-auth-private-key";
/** The WSL distro select box */
export const TID_WSL_DISTRO_SELECT = "wsl-distro-select";
/** The WSL Linux user input box */
export const TID_WSL_USER_INPUT = "wsl-user-input";
/** The Docker container select box */
export const TID_DOCKER_CONTAINER_SELECT = "docker-container-select";
/** The Docker container name/ID input box */
export const TID_DOCKER_CONTAINER_INPUT = "docker-container-input";
/** The Server remote service URL input box */
export const TID_SERVER_URL_INPUT = "server-url-input";
/** The Server remote service name input box */
export const TID_SERVER_NAME_INPUT = "server-name-input";
/** The Server remote service token input box */
export const TID_SERVER_TOKEN_INPUT = "server-token-input";
/** The Server remote default workspace path input box */
export const TID_SERVER_WORKSPACE_PATH_INPUT = "server-workspace-path-input";
/** The SSH connection confirm button */
export const TID_SSH_CONNECT_BUTTON = "ssh-connect-button";
/** The SSH dialog cancel button */
export const TID_SSH_CANCEL_BUTTON = "ssh-cancel-button";

// Sidebar
/** The sidebar container */
export const TID_SIDEBAR = "sidebar";
/** The conversation secondary section in the project view */
export const TID_CONVERSATION_SECTION = "conversation-section";
/** The project secondary section in the project view */
export const TID_PROJECT_SECTION = "project-section";
/** The new-project button of the project section */
export const TID_VIRTUAL_PROJECT_ADD = "virtual-project-add";
/** The new-task button of the task section (global creation, with cwd as the default execution directory) */
export const TID_VIRTUAL_PROJECT_NEW_TASK = "virtual-project-new-task";
/** A project row (the parent section carries data-project-id / data-project-name) */
export const TID_VIRTUAL_PROJECT_ROW = "virtual-project-row";
/** The project row expand/collapse trigger (aria-expanded shows whether the task list is expanded) */
export const TID_VIRTUAL_PROJECT_TOGGLE = "virtual-project-toggle";
/** The unread indicator of a collapsed project row */
export const TID_VIRTUAL_PROJECT_UNREAD = "virtual-project-unread";
/** The project row task list container */
export const TID_VIRTUAL_PROJECT_TASKS = "virtual-project-tasks";
/** The project row hover action area */
export const TID_VIRTUAL_PROJECT_ACTIONS = "virtual-project-actions";
/** The project row more-menu trigger */
export const TID_VIRTUAL_PROJECT_MENU = "virtual-project-menu";
/** The project row open-file-tree button (a dropdown trigger when there are multiple roots) */
export const TID_VIRTUAL_PROJECT_FILES = "virtual-project-files";
/** The project row new-task button (cwd = the project's main directory) */
export const TID_VIRTUAL_PROJECT_CREATE_TASK = "virtual-project-create-task";
/** The prefix of project row menu / right-click actions, see virtualProjectActionTestId */
export const TID_VIRTUAL_PROJECT_ACTION_PREFIX = "virtual-project";
/** The global pinned task area */
export const TID_PROJECT_PINNED_TASKS = "project-pinned-tasks";
/** A remote host group (data-host-id is the host id) */
export const TID_REMOTE_PROJECT_HOST = "remote-project-host";
/** The Composer workspace selection trigger */
export const TID_COMPOSER_WORKSPACE_TRIGGER = "composer-workspace-trigger";
/** The remote connection entry of the Composer workspace menu */
export const TID_COMPOSER_REMOTE_CONNECTION = "composer-remote-connection";
/** The Composer current-project unbind button */
export const TID_COMPOSER_PROJECT_DETACH = "composer-project-detach";
/** The non-project work entry of the Composer workspace menu */
export const TID_COMPOSER_WORK_OUTSIDE_PROJECT = "composer-work-outside-project";
// ChatView
/** The chat view container */
export const TID_CHAT_VIEW = "chat-view";
/** The chat message list */
export const TID_CHAT_MESSAGES = "chat-messages";
/** The error banner above the chat input area */
export const TID_CHAT_ERROR_BANNER = "chat-error-banner";
/** The details button of a Hook-block error */
export const TID_CHAT_ERROR_DETAILS_BUTTON = "chat-error-details-button";
/** The icon on the left of the Hook-block error banner */
export const TID_CHAT_ERROR_HOOK_ICON = "chat-error-hook-icon";
/** The chat empty-state container */
export const TID_CHAT_EMPTY = "chat-empty";
/** The chat input box */
export const TID_CHAT_INPUT = "chat-input";
/** The chat attachment button */
export const TID_CHAT_ATTACHMENT_BUTTON = "chat-attachment-button";
/** A chat attachment menu item */
export const TID_CHAT_ATTACHMENT_MENU_ITEM = "chat-attachment-menu-item";
/** The chat send button */
export const TID_CHAT_SEND_BUTTON = "chat-send-button";
/** The chat stop button */
export const TID_CHAT_STOP_BUTTON = "chat-stop-button";
/** The chat loading indicator */
export const TID_CHAT_LOADING = "chat-loading";
/** The chat context compaction timeline bar (the dynamic suffix is inputId or operationId) */
export const TID_CHAT_COMPACT_MARKER = "chat-compact-marker";
/** The retry button after a chat context compaction fails/is interrupted (the dynamic suffix is inputId or operationId) */
export const TID_CHAT_COMPACT_RETRY_BUTTON = "chat-compact-retry-button";
/** The chat goal verification timeline bar (the dynamic suffix is targetId:goalIteration or verificationId) */
export const TID_CHAT_GOAL_VERIFICATION_MARKER = "chat-goal-verification-marker";
/** The chat queue panel */
export const TID_CHAT_QUEUE_PANEL = "chat-queue-panel";
/** A chat queue item (the dynamic suffix is queueItemId) */
export const TID_CHAT_QUEUE_ITEM = "chat-queue-item";
/** The content of a chat queue item (the dynamic suffix is queueItemId) */
export const TID_CHAT_QUEUE_ITEM_CONTENT = "chat-queue-item-content";
/** The send-now button of a chat queue item (the dynamic suffix is queueItemId) */
export const TID_CHAT_QUEUE_SEND_NOW_BUTTON = "chat-queue-send-now-button";
/** The edit button of a chat queue item (the dynamic suffix is queueItemId) */
export const TID_CHAT_QUEUE_EDIT_BUTTON = "chat-queue-edit-button";
/** The edit input box of a chat queue item (the dynamic suffix is queueItemId) */
export const TID_CHAT_QUEUE_EDIT_INPUT = "chat-queue-edit-input";
/** The edit save button of a chat queue item (the dynamic suffix is queueItemId) */
export const TID_CHAT_QUEUE_EDIT_SAVE_BUTTON = "chat-queue-edit-save-button";
/** The edit cancel button of a chat queue item (the dynamic suffix is queueItemId) */
export const TID_CHAT_QUEUE_EDIT_CANCEL_BUTTON = "chat-queue-edit-cancel-button";
/** The delete button of a chat queue item (the dynamic suffix is queueItemId) */
export const TID_CHAT_QUEUE_REMOVE_BUTTON = "chat-queue-remove-button";
/** The drag handle of a chat queue item (the dynamic suffix is queueItemId) */
export const TID_CHAT_QUEUE_DRAG_HANDLE = "chat-queue-drag-handle";
/** A chat user message container (the dynamic suffix is messageId) */
export const TID_CHAT_USER_MESSAGE = "chat-user-message";
/** A chat assistant message container (the dynamic suffix is messageId) */
export const TID_CHAT_ASSISTANT_MESSAGE = "chat-assistant-message";
/** The history collapse trigger of a chat assistant message (the dynamic suffix is historyStateKey) */
export const TID_CHAT_ASSISTANT_HISTORY_TRIGGER = "chat-assistant-history-trigger";
/** The history collapse content of a chat assistant message (the dynamic suffix is historyStateKey) */
export const TID_CHAT_ASSISTANT_HISTORY_CONTENT = "chat-assistant-history-content";
/** The task title of a standalone background result turn (the dynamic suffix is the turn key) */
export const TID_CHAT_BACKGROUND_RESULT_TITLE = "chat-background-result-title";
/** A chat tool call block container (the dynamic suffix is toolCallId) */
export const TID_CHAT_TOOL_CALL_BLOCK = "chat-tool-call-block";
/** The edit button of a chat user message (the dynamic suffix is messageId) */
export const TID_CHAT_MESSAGE_EDIT_BUTTON = "chat-message-edit-button";
/** The edit input box of a chat user message (the dynamic suffix is messageId) */
export const TID_CHAT_MESSAGE_EDIT_INPUT = "chat-message-edit-input";
/** The edit submit button of a chat user message (the dynamic suffix is messageId) */
export const TID_CHAT_MESSAGE_EDIT_SUBMIT = "chat-message-edit-submit";
/** The edit cancel button of a chat user message (the dynamic suffix is messageId) */
export const TID_CHAT_MESSAGE_EDIT_CANCEL = "chat-message-edit-cancel";
/** The fork button of a chat assistant message (the dynamic suffix is messageId) */
export const TID_CHAT_MESSAGE_FORK_BUTTON = "chat-message-fork-button";
/** The undo/re-apply button of the chat change summary (the dynamic suffix is messageId) */
export const TID_CHAT_CHANGE_SUMMARY_TOGGLE_FILES_BUTTON =
  "chat-change-summary-toggle-files-button";
/** The prefix hint panel of the chat input box */
export const TID_PROMPT_SUGGESTION_PANEL = "prompt-suggestion-panel";
/** A prefix hint group of the chat input box (the dynamic suffix is the group id) */
export const TID_PROMPT_SUGGESTION_SECTION = "prompt-suggestion-section";
/** A prefix hint option of the chat input box (the dynamic suffix is the option id) */
export const TID_PROMPT_SUGGESTION_OPTION = "prompt-suggestion-option";
/** The prefix hint status row of the chat input box (the dynamic suffix is the group id) */
export const TID_PROMPT_SUGGESTION_STATUS = "prompt-suggestion-status";

// TaskList
/** The task list container */
export const TID_TASK_LIST = "task-list";
/** The new-task button */
export const TID_TASK_NEW_BUTTON = "task-new-button";
/** A task list entry (the dynamic suffix is taskId) */
export const TID_TASK_ITEM = "task-item";
/** The task list empty state */
export const TID_TASK_EMPTY = "task-empty";
/** The task archive button (the dynamic suffix is taskId) */
export const TID_TASK_ARCHIVE = "task-archive";
/** The settings entry button below the task list */
export const TID_TASK_SETTINGS_BUTTON = "task-settings-button";

// Settings
/** The settings page container */
export const TID_SETTINGS_PAGE = "settings-page";
/** The settings page back-to-workspace button */
export const TID_SETTINGS_BACK_BUTTON = "settings-back-button";
/** A section entry on the left of the settings page (the dynamic suffix is the section id) */
export const TID_SETTINGS_SECTION_NAV = "settings-section-nav";
/** The personalization (user custom instructions) editor */
export const TID_SETTINGS_PERSONALIZATION_EDITOR = "settings-personalization-editor";
/** The personalization save button */
export const TID_SETTINGS_PERSONALIZATION_SAVE = "settings-personalization-save";
/** The personalization cancel button */
export const TID_SETTINGS_PERSONALIZATION_CANCEL = "settings-personalization-cancel";
/** The personalization content over-limit hint */
export const TID_SETTINGS_PERSONALIZATION_SIZE_HINT = "settings-personalization-size-hint";
/** The enhanced Find/Grep switch in general settings */
export const TID_SETTINGS_TOOL_SEARCH_SELECT = "settings-tool-search-select";
export const TID_SETTINGS_TOOL_SEARCH_OPTION = "settings-tool-search-option";
export const TID_SETTINGS_NATIVE_SEARCH_SWITCH = "settings-native-search-switch";
/** The token budget reminder switch in behavior and tools */
export const TID_SETTINGS_TOTAL_TOKENS_REMINDER_SWITCH = "settings-total-tokens-reminder-switch";
/** The Agent-always-runs-in-background switch in behavior and tools */
export const TID_SETTINGS_AGENT_ALWAYS_BACKGROUND_SWITCH =
  "settings-agent-always-background-switch";
/** The Agent reply language input box in behavior and tools */
export const TID_SETTINGS_REPLY_LANGUAGE_INPUT = "settings-reply-language-input";
/** The read-only input box of the data storage path in general settings */
export const TID_SETTINGS_DATA_BASE_DIR_INPUT = "settings-data-base-dir-input";
/** The directory pick button of the data storage path in general settings */
export const TID_SETTINGS_DATA_BASE_DIR_BROWSE = "settings-data-base-dir-browse";
/** The save button of the data storage path in general settings */
export const TID_SETTINGS_DATA_BASE_DIR_SAVE = "settings-data-base-dir-save";
/** The copy / pending-restart / failed status of the data storage path in general settings */
export const TID_SETTINGS_DATA_BASE_DIR_STATUS = "settings-data-base-dir-status";
/** The top tab of the resource manager (suffix=cpu|memory|storage) */
export const TID_RESOURCE_MANAGER_TAB = "resource-manager-tab";
/** Resource manager "Storage" tab: the section container */
export const TID_RESOURCE_MANAGER_STORAGE_SECTION = "resource-manager-storage-section";
/** Resource manager "Storage" tab: the total usage number */
export const TID_RESOURCE_MANAGER_STORAGE_TOTAL = "resource-manager-storage-total";
/** Resource manager "Storage" tab: the scan state (data-state=scanning|complete|cancelled|failed|idle) */
export const TID_RESOURCE_MANAGER_STORAGE_STATUS = "resource-manager-storage-status";
/** Resource manager "Storage" tab: the recalculate button */
export const TID_RESOURCE_MANAGER_STORAGE_RESCAN = "resource-manager-storage-rescan";
/** Resource manager "Storage" tab: a disk card (suffix=volume key index) */
export const TID_RESOURCE_MANAGER_STORAGE_DISK_CARD = "resource-manager-storage-disk-card";
/** Resource manager "Storage" tab: a root directory row inside a disk card (suffix=rootId) */
export const TID_RESOURCE_MANAGER_STORAGE_ROOT = "resource-manager-storage-root";
/** Resource manager "Storage" tab: a category row (suffix=categoryId) */
export const TID_RESOURCE_MANAGER_STORAGE_CATEGORY_ROW = "resource-manager-storage-category-row";
/** Resource manager "Storage" tab: the size of a category row (suffix=categoryId) */
export const TID_RESOURCE_MANAGER_STORAGE_CATEGORY_SIZE = "resource-manager-storage-category-size";
/** Resource manager "Storage" tab: the category cleanup button (suffix=categoryId) */
export const TID_RESOURCE_MANAGER_STORAGE_CATEGORY_CLEAN =
  "resource-manager-storage-category-clean";
/** Resource manager "Storage" tab: the category detail view */
export const TID_RESOURCE_MANAGER_STORAGE_DETAIL = "resource-manager-storage-detail";
/** Resource manager "Storage" tab: the detail back button */
export const TID_RESOURCE_MANAGER_STORAGE_DETAIL_BACK = "resource-manager-storage-detail-back";
/** Resource manager "Storage" tab: a detail entry row */
export const TID_RESOURCE_MANAGER_STORAGE_DETAIL_ENTRY = "resource-manager-storage-detail-entry";
/** Resource manager "Storage" tab: the cleanup confirmation dialog */
export const TID_RESOURCE_MANAGER_STORAGE_CONFIRM_DIALOG =
  "resource-manager-storage-confirm-dialog";
/** Resource manager "Storage" tab: the confirm button of the cleanup confirmation dialog */
export const TID_RESOURCE_MANAGER_STORAGE_CONFIRM_ACCEPT =
  "resource-manager-storage-confirm-accept";
/** Resource manager "Storage" tab: the cancel button of the cleanup confirmation dialog */
export const TID_RESOURCE_MANAGER_STORAGE_CONFIRM_CANCEL =
  "resource-manager-storage-confirm-cancel";
/** The master switch in the Memory settings module */
export const TID_SETTINGS_MEMORY_SWITCH = "settings-memory-switch";
/** The Memory settings module refresh button */
export const TID_SETTINGS_MEMORY_REFRESH = "settings-memory-refresh";
/** The Memory Workspace Scope menu trigger */
export const TID_SETTINGS_MEMORY_SCOPE_TRIGGER = "settings-memory-scope-trigger";
/** The Memory Workspace Scope icon */
export const TID_SETTINGS_MEMORY_SCOPE_ICON = "settings-memory-scope-icon";
/** The file count of the current Memory Workspace */
export const TID_SETTINGS_MEMORY_COUNT = "settings-memory-count";
/** The Memory file name search input box */
export const TID_SETTINGS_MEMORY_SEARCH_INPUT = "settings-memory-search-input";
/** The Memory file name search clear button */
export const TID_SETTINGS_MEMORY_SEARCH_CLEAR = "settings-memory-search-clear";
/** The button from the Memory project file list back to the project list */
export const TID_SETTINGS_MEMORY_BACK_PROJECTS = "settings-memory-back-projects";
/** The button from the Memory file body back to the project file list */
export const TID_SETTINGS_MEMORY_BACK_MEMORIES = "settings-memory-back-memories";
/** A Memory workspace row (the dynamic suffix is the workspace id) */
export const TID_SETTINGS_MEMORY_WORKSPACE = "settings-memory-workspace";

/** A Memory file row (the dynamic suffix is the file name) */
export const TID_SETTINGS_MEMORY_FILE = "settings-memory-file";
/** A Memory file type icon (the dynamic suffix is the file name) */
export const TID_SETTINGS_MEMORY_FILE_ICON = "settings-memory-file-icon";
/** A Memory file name (the dynamic suffix is the file name) */
export const TID_SETTINGS_MEMORY_FILE_NAME = "settings-memory-file-name";
/** A Memory file update time (the dynamic suffix is the file name) */
export const TID_SETTINGS_MEMORY_FILE_UPDATED_AT = "settings-memory-file-updated-at";
/** The Memory file editor button group (the dynamic suffix is the file name) */
export const TID_SETTINGS_MEMORY_FILE_EDITOR_ACTIONS = "settings-memory-file-editor-actions";
/** The Memory raw Markdown preview */
export const TID_SETTINGS_MEMORY_PREVIEW = "settings-memory-preview";
/** The AskUserQuestion auto-continue switch in general settings */
export const TID_SETTINGS_ASK_USER_QUESTION_AUTO_RESOLUTION_SWITCH =
  "settings-ask-user-question-auto-resolution-switch";
/** The interface language dropdown trigger in the general section of the settings page */
export const TID_SETTINGS_LOCALE_SELECT_TRIGGER = "settings-locale-select-trigger";
/** An interface language dropdown item in the general section of the settings page (the dynamic suffix is the locale preference) */
export const TID_SETTINGS_LOCALE_SELECT_ITEM = "settings-locale-select-item";
/** A user/workspace MCP list row (the dynamic suffix is the MCP runtime name) */
export const TID_MCP_SERVER_ROW = "mcp-server-row";
/** A plugin MCP list row (the dynamic suffix is the MCP runtime name) */
export const TID_PLUGIN_MCP_SERVER_ROW = "plugin-mcp-server-row";
/** The MCP OAuth authorize button (the dynamic suffix is the MCP runtime name) */
export const TID_MCP_OPEN_AUTHORIZATION_BUTTON = "mcp-open-authorization-button";
/** A subagent list row (the dynamic suffix is the subagent name) */
export const TID_SUBAGENT_ROW = "subagent-row";
/** The model selection control of a built-in subagent (the dynamic suffix is the subagent name) */
export const TID_SUBAGENT_BUILT_IN_MODEL_TRIGGER = "subagent-built-in-model-trigger";
/** The top-level usage statistics tab of the settings page (the dynamic suffix is the usage tab id) */
export const TID_SETTINGS_USAGE_TAB = "settings-usage-tab";
/** The usage statistics entry in the sidebar avatar menu */
export const TID_SIDEBAR_CODING_PLAN_USAGE_BUTTON = "sidebar-coding-plan-usage-button";

// Model Provider Settings
/** The add button at the top of model providers */
export const TID_MODEL_PROVIDER_ADD_PROVIDER_BUTTON = "model-provider-add-provider-button";
/** The model provider Template selection page */
export const TID_MODEL_PROVIDER_TEMPLATE_PICKER = "model-provider-template-picker";
/** A model provider Template selection item (the dynamic suffix is templateId, custom means purely custom) */
export const TID_MODEL_PROVIDER_TEMPLATE_ITEM = "model-provider-template-item";
/** The button from the model provider Template selection page back to the current Provider details */
export const TID_MODEL_PROVIDER_TEMPLATE_BACK_BUTTON = "model-provider-template-back-button";
/** A left navigation entry of model providers (the dynamic suffix is the provider node key) */
export const TID_MODEL_PROVIDER_NAV_ITEM = "model-provider-nav-item";
/** The model provider connection method dropdown trigger */
export const TID_MODEL_PROVIDER_CONNECTION_MODE_TRIGGER = "model-provider-connection-mode-trigger";
/** The shortcut entry in the settings page for the number of existing Start Plans. */
export const TID_MODEL_PROVIDER_START_PLAN_COUNT_SHORTCUT =
  "model-provider-start-plan-count-shortcut";
export const TID_MODEL_PROVIDER_START_PLAN_SWITCH_PREFIX =
  "model-provider-start-plan-switch-prefix";
/** A model provider connection method dropdown item (the dynamic suffix is the connection method key) */
export const TID_MODEL_PROVIDER_CONNECTION_MODE_ITEM = "model-provider-connection-mode-item";
/** The model provider details API Key input box */
export const TID_MODEL_PROVIDER_API_KEY_INPUT = "model-provider-api-key-input";
/** The model provider name edit button */
export const TID_MODEL_PROVIDER_NAME_EDIT_BUTTON = "model-provider-name-edit-button";
/** The model provider name edit input box */
export const TID_MODEL_PROVIDER_NAME_INPUT = "model-provider-name-input";
/** The model provider Base URL input box */
export const TID_MODEL_PROVIDER_BASE_URL_INPUT = "model-provider-base-url-input";
/** The model provider API format dropdown trigger */
export const TID_MODEL_PROVIDER_API_FORMAT_TRIGGER = "model-provider-api-format-trigger";
/** A model provider API format dropdown item (the dynamic suffix is the API format) */
export const TID_MODEL_PROVIDER_API_FORMAT_ITEM = "model-provider-api-format-item";
/** A model provider model input box (the dynamic suffix is the model row number) */
export const TID_MODEL_PROVIDER_MODEL_INPUT = "model-provider-model-input";
/** A model provider model delete button (the dynamic suffix is the model row number) */
export const TID_MODEL_PROVIDER_MODEL_DELETE_BUTTON = "model-provider-model-delete-button";
/** The model provider add-model button */
export const TID_MODEL_PROVIDER_ADD_MODEL_BUTTON = "model-provider-add-model-button";

// Chat Toolbar
/** The chat toolbar model selection button */
export const TID_CHAT_MODEL_SELECT_TRIGGER = "chat-model-select-trigger";
/** The guide bubble on the model selection button (such as the hint after a server-side rule switches the draft model) */
export const TID_CHAT_MODEL_GUIDE = "chat-model-guide";
/** The close button of the model guide bubble */
export const TID_CHAT_MODEL_GUIDE_DISMISS = "chat-model-guide-dismiss";
/** A chat toolbar model provider group (the dynamic suffix is the provider group key) */
export const TID_CHAT_MODEL_SELECT_GROUP = "chat-model-select-group";
/** A chat toolbar model selection entry (the dynamic suffix is the model value) */
export const TID_CHAT_MODEL_SELECT_ITEM = "chat-model-select-item";
/** The chat toolbar thinking depth selection button */
export const TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER = "chat-thought-level-select-trigger";
/** A chat toolbar thinking depth selection entry (the dynamic suffix is the thinking depth value) */
export const TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM = "chat-thought-level-select-item";
/** The chat toolbar mode selection button (the v4 switchCollaborationMode e2e anchor) */
export const TID_CHAT_MODE_SELECT_TRIGGER = "chat-mode-select-trigger";
/** A chat toolbar mode selection entry (the dynamic suffix is the mode value) */
export const TID_CHAT_MODE_SELECT_ITEM = "chat-mode-select-item";
/** The chat toolbar context consumption button */
export const TID_CHAT_CONTEXT_USAGE_TRIGGER = "chat-context-usage-trigger";
/** The thinking block collapse trigger button */
export const TID_CHAT_REASONING_TRIGGER = "chat-reasoning-trigger";
/** The thinking block collapsed content container */
export const TID_CHAT_REASONING_CONTENT = "chat-reasoning-content";

// Workspace
/** The main content area header */
export const TID_WORKSPACE_HEADER = "workspace-header";
/** The workspace title */
export const TID_WORKSPACE_TITLE = "workspace-title";
/** The workspace path */
export const TID_WORKSPACE_PATH = "workspace-path";
/** The workspace Header more-menu button */
export const TID_WORKSPACE_MORE_BUTTON = "workspace-more-button";
/** The question-mark help menu trigger button at the top right */
export const TID_WORKSPACE_HELP_MENU_TRIGGER = "workspace-help-menu-trigger";
/** The "Resource manager" item in the question-mark help menu (desktop only) */
export const TID_WORKSPACE_HELP_MENU_RESOURCE_MANAGER = "workspace-help-menu-resource-manager";
/** The workspace file tree panel */
export const TID_WORKSPACE_FILE_TREE_PANEL = "workspace-file-tree-panel";
/** The workspace file tree refresh button */
export const TID_WORKSPACE_FILE_TREE_REFRESH_BUTTON = "workspace-file-tree-refresh-button";
/** A workspace file tree entry (the dynamic suffix is the absolute file path) */
export const TID_WORKSPACE_FILE_TREE_ROW = "workspace-file-tree-row";
// SSH error hint
/** The SSH connection error message */
export const TID_SSH_ERROR = "ssh-error";
/** The SSH connection success hint */
export const TID_SSH_SUCCESS = "ssh-success";

// V4 session pane (protocol-v4 vertical slice; the locating protocol carries a paneId dimension: with two panes in one session, the paneId suffix tells them apart)
/** The v4 session pane container (the dynamic suffix is paneId) */
export const TID_V4_SESSION_PANE = "v4-session-pane";
/** The v4 message timeline container */
export const TID_V4_TIMELINE = "v4-timeline";
/** A v4 projection row (the dynamic suffix is rowId) */
export const TID_V4_ROW = "v4-row";
/** The v4 composer workspace Hook pending-review entry and unread dot */
export const TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER = "v4-workspace-hook-pending-trigger";
export const TID_V4_WORKSPACE_HOOK_PENDING_UNREAD = "v4-workspace-hook-pending-unread";
/** The v4 workspace Hook pending-review click popover */
export const TID_V4_WORKSPACE_HOOK_PENDING_POPOVER = "v4-workspace-hook-pending-popover";
/** The "go review" button of the v4 workspace Hook pending-review popover */
export const TID_V4_WORKSPACE_HOOK_PENDING_REVIEW = "v4-workspace-hook-pending-review";
/** The "ignore" button of the v4 workspace Hook pending-review popover */
export const TID_V4_WORKSPACE_HOOK_PENDING_DISMISS = "v4-workspace-hook-pending-dismiss";
/** The v4 composer workspace MCP pending-review entry, unread dot and click popover */
export const TID_V4_WORKSPACE_MCP_PENDING_TRIGGER = "v4-workspace-mcp-pending-trigger";
export const TID_V4_WORKSPACE_MCP_PENDING_UNREAD = "v4-workspace-mcp-pending-unread";
export const TID_V4_WORKSPACE_MCP_PENDING_POPOVER = "v4-workspace-mcp-pending-popover";
export const TID_V4_WORKSPACE_MCP_PENDING_REVIEW = "v4-workspace-mcp-pending-review";
export const TID_V4_WORKSPACE_MCP_PENDING_DISMISS = "v4-workspace-mcp-pending-dismiss";
/** The v4 composer container */
export const TID_V4_COMPOSER = "v4-composer";
/** The v4 composer text input */
export const TID_V4_COMPOSER_INPUT = "v4-composer-input";
/** The v4 composer computer-use (CUA) persistent entry button */
export const TID_V4_COMPOSER_CUA_ENTRY = "v4-composer-cua-entry";
/** The v4 composer send button */
export const TID_V4_COMPOSER_SEND = "v4-composer-send";
/** The v4 composer voice input button (data-voice-state marks idle / requesting / recording / finishing) */
export const TID_V4_COMPOSER_VOICE_INPUT = "v4-composer-voice-input";
/** The v4 composer voice input volume dot matrix (data-voice-active-dots is the number of dots currently lit) */
export const TID_V4_COMPOSER_VOICE_WAVEFORM = "v4-composer-voice-waveform";
/** The v4 composer microphone permission guide popover (data-voice-permission-phase is denied / restart-required) */
export const TID_V4_COMPOSER_VOICE_PERMISSION_GUIDE = "v4-composer-voice-permission-guide";
/** Microphone permission guide popover: re-authorize (macOS only) */
export const TID_V4_COMPOSER_VOICE_PERMISSION_REAUTHORIZE =
  "v4-composer-voice-permission-reauthorize";
/** Microphone permission guide popover: open system settings */
export const TID_V4_COMPOSER_VOICE_PERMISSION_OPEN_SETTINGS =
  "v4-composer-voice-permission-open-settings";
/** Microphone permission guide popover: restart Spark */
export const TID_V4_COMPOSER_VOICE_PERMISSION_RELAUNCH = "v4-composer-voice-permission-relaunch";
/** v4 paused-queue send confirmation: clear the queue and send */
export const TID_V4_COMPOSER_CLEAR_QUEUE_SEND = "v4-composer-clear-queue-send";
/** v4 paused-queue send confirmation: keep the queue and send */
export const TID_V4_COMPOSER_KEEP_QUEUE_SEND = "v4-composer-keep-queue-send";
/** The v4 paused-queue send confirmation dialog */
export const TID_V4_PAUSED_QUEUE_SEND_DIALOG = "v4-paused-queue-send-dialog";
/** A V4 composer attachment chip (the dynamic suffix is the attachment id) */
export const TID_V4_ATTACHMENT = "v4-attachment";
/** The V4 composer attachment upload progress (the dynamic suffix is the attachment id) */
export const TID_V4_ATTACHMENT_UPLOAD_PROGRESS = "v4-attachment-upload-progress";
/** The V4 composer attachment upload retry (the dynamic suffix is the attachment id) */
export const TID_V4_ATTACHMENT_UPLOAD_RETRY = "v4-attachment-upload-retry";
/** The v4 stop button */
export const TID_V4_STOP = "v4-stop";
/** The v4 assistant row fork button (the dynamic suffix is rowId) */
export const TID_V4_FORK = "v4-fork";
/** The v4 fork destination menu: fork in the current directory (the dynamic suffix is rowId) */
export const TID_V4_FORK_HERE = "v4-fork-here";
/** The v4 fork destination menu: fork in a new worktree (the dynamic suffix is rowId) */
export const TID_V4_FORK_TO_WORKTREE = "v4-fork-to-worktree";
/** The worktree checkbox in the header of the new-task composer */
export const TID_WORKTREE_TOGGLE = "composer-worktree-toggle";
/** The progress card of the worktree creation view (data-phase = creating / starting-session / failed) */
export const TID_WORKTREE_CREATION_CARD = "worktree-creation-card";
/** Creation failed: retry */
export const TID_WORKTREE_CREATION_RETRY = "worktree-creation-retry";
/** Creation failed: do not use a worktree */
export const TID_WORKTREE_CREATION_CONTINUE_LOCAL = "worktree-creation-continue-local";
/** Creation failed: give up */
export const TID_WORKTREE_CREATION_DISMISS = "worktree-creation-dismiss";
/** The "worktree created" marker in the session history */
export const TID_WORKTREE_CREATED_MARKER = "worktree-created-marker";
/** A task row in the sidebar that is creating a worktree */
export const TID_WORKTREE_CREATING_ROW = "worktree-creating-row";
/** The worktree icon of a sidebar task row */
export const TID_TASK_ROW_WORKTREE_ICON = "task-row-worktree-icon";
/** The v4 assistant row retry button (the dynamic suffix is rowId) */
export const TID_V4_RETRY = "v4-retry";
/** The v4 assistant row like button (the dynamic suffix is rowId) */
export const TID_V4_FEEDBACK_LIKE = "v4-feedback-like";
/** The v4 assistant row dislike button (the dynamic suffix is rowId) */
export const TID_V4_FEEDBACK_DISLIKE = "v4-feedback-dislike";
/** The v4 turn Hook details button (the dynamic suffix is the product turnId) */
export const TID_V4_HOOK_DETAILS_TRIGGER = "v4-hook-details-trigger";
/** The v4 turn Hook details Popover (the dynamic suffix is the product turnId) */
export const TID_V4_HOOK_DETAILS_CONTENT = "v4-hook-details-content";
/** The v4 user row edit button (the dynamic suffix is rowId) */
export const TID_V4_EDIT = "v4-edit";
/** The v4 user query edit input box (the dynamic suffix is rowId) */
export const TID_V4_EDIT_INPUT = "v4-edit-input";
/** The v4 user query edit submit button (the dynamic suffix is rowId) */
export const TID_V4_EDIT_SUBMIT = "v4-edit-submit";
/** The v4 user query edit cancel button (the dynamic suffix is rowId) */
export const TID_V4_EDIT_CANCEL = "v4-edit-cancel";
/** The v4 user query edit attachment delete button (the dynamic suffix is rowId-index) */
export const TID_V4_EDIT_ATTACHMENT_REMOVE = "v4-edit-attachment-remove";
export const TID_V4_EDIT_REWIND_WORKSPACE = "v4-edit-rewind-workspace";
/** The v4 edit file conflict dialog */
export const TID_V4_EDIT_WORKSPACE_CONFLICT_DIALOG = "v4-edit-workspace-conflict-dialog";
/** After a v4 edit file conflict, downgrade to trimming the conversation only */
export const TID_V4_EDIT_WORKSPACE_CONFLICT_CONVERSATION_ONLY =
  "v4-edit-workspace-conflict-conversation-only";
/**
 * The v4 composer edit-state status bar. Attributes: data-edit-target-kind (userQuery|queueItem),
 * data-edit-target-id（rowId|queueItemId）、data-edit-state（editing|invalid）、
 * data-edit-invalid-reason（notLatest|queueItemRemoved|editLockLost）
 */
export const TID_V4_COMPOSER_EDIT_BAR = "v4-composer-edit-bar";
/** The v4 composer edit-state "Cancel" button */
export const TID_V4_COMPOSER_EDIT_CANCEL = "v4-composer-edit-cancel";
/** The dialog confirming unsaved changes when the v4 composer edit state switches target (reuses ConfirmDialog, the confirm button is TID_CONFIRM_DIALOG_CONFIRM) */
export const TID_V4_COMPOSER_EDIT_SWITCH_DIALOG = "v4-composer-edit-switch-dialog";
/** The dialog "also apply to all queued messages" after a v4 composer edit is submitted (reuses ConfirmDialog, confirm = apply to queued messages) */
export const TID_V4_COMPOSER_EDIT_APPLY_QUEUE_DIALOG = "v4-composer-edit-apply-queue-dialog";
/** The "editing below" placeholder of the edited v4 user row (the dynamic suffix is rowId) */
export const TID_V4_EDIT_IN_COMPOSER_HINT = "v4-edit-in-composer-hint";
/** The outer wrapper that carries the hover hint when the v4 file summary "Undo" is disabled by the session lock */
export const TID_V4_FILE_SUMMARY_UNDO_LOCKED = "v4-file-summary-undo-locked";
/** The outer wrapper that carries the hover hint when "Undo file" in the v4 file undo dialog is disabled by the session lock */
export const TID_V4_FILE_REWIND_CONFIRM_LOCKED = "v4-file-rewind-confirm-locked";
/** The v4 queue panel container */
export const TID_V4_QUEUE = "v4-queue";
/** The v4 paused-queue reason / resume hint bar */
export const TID_V4_QUEUE_PAUSED_BANNER = "v4-queue-paused-banner";
/** The v4 paused-queue resume-auto-consume button */
export const TID_V4_QUEUE_RESUME = "v4-queue-resume";
/** The v4 queue item inline edit input box (the dynamic suffix is queueItemId) */
/** A v4 queue item (the dynamic suffix is queueItemId) */
export const TID_V4_QUEUE_ITEM = "v4-queue-item";
/** The v4 queue item delete button (the dynamic suffix is queueItemId) */
export const TID_V4_QUEUE_ITEM_DELETE = "v4-queue-item-delete";
/** The v4 queue item edit button (the dynamic suffix is queueItemId) */
export const TID_V4_QUEUE_ITEM_EDIT = "v4-queue-item-edit";
/**
 * The v4 queue item edit lock placeholder (the dynamic suffix is queueItemId). data-edit-lock-owner=self means this editor
 * holds it and shows "editing below"; other means another window or device holds it.
 */
export const TID_V4_QUEUE_ITEM_EDIT_LOCK = "v4-queue-item-edit-lock";
/** The v4 queue item manual edit-lock release button (the dynamic suffix is queueItemId, shown only when owner=other) */
export const TID_V4_QUEUE_ITEM_RELEASE_EDIT = "v4-queue-item-release-edit";
/** The v4 queue item send-now button (the dynamic suffix is queueItemId) */
export const TID_V4_QUEUE_ITEM_SEND_NOW = "v4-queue-item-send-now";
/** The v4 queue item move-up button (the dynamic suffix is queueItemId) */
export const TID_V4_QUEUE_ITEM_UP = "v4-queue-item-up";
/** v4 input control: the queue autoDrain switch button (setAutoDrain command) */
export const TID_V4_AUTODRAIN_TOGGLE = "v4-autodrain-toggle";
/** v4 input control: the followup routing mode switch button (setFollowupMode command) */
export const TID_V4_FOLLOWUP_TOGGLE = "v4-followup-toggle";
/** The v4 session title display (meta.title, a placeholder is shown when empty) */
export const TID_V4_SESSION_TITLE = "v4-session-title";
/** The v4 session rename input box (renameSession command) */
export const TID_V4_RENAME_INPUT = "v4-rename-input";
/** The v4 session rename submit button (renameSession command) */
export const TID_V4_RENAME_SUBMIT = "v4-rename-submit";
/** The v4 goal status banner (objective + status, a projection of the sendGoalCommand/resumeGoal effect) */
export const TID_V4_GOAL_BANNER = "v4-goal-banner";
/** The v4 session delete button (deleteSession command; returns to draft after deletion) */
export const TID_V4_DELETE_SESSION = "v4-delete-session";
/** The v4 background work panel (backgroundWorks projection) */
export const TID_V4_BACKGROUND_WORKS = "v4-background-works";
/** A v4 background work item (the dynamic suffix is workId) */
export const TID_V4_BACKGROUND_WORK_ITEM = "v4-background-work-item";
/** The v4 background work cancel button (cancelBackgroundWork command; the dynamic suffix is workId) */
export const TID_V4_BACKGROUND_WORK_CANCEL = "v4-background-work-cancel";
/** The v4 model config display (data-provider/data-model/data-thought, a projection of the switchModelConfig effect) */
export const TID_V4_MODEL_CONFIG = "v4-model-config";
// v4-model-provider-input / v4-model-model-input / v4-model-thought-input /
// v4-model-apply (the debug form) has been retired; model switching is carried by the composer toolbar's
// TID_CHAT_MODEL_SELECT_* / TID_CHAT_THOUGHT_LEVEL_SELECT_*.
/** The v4 subscription failure reconnect button */
export const TID_V4_RETRY_SUBSCRIBE = "v4-retry-subscribe";
/** The v4 userInput interaction dialog container */
export const TID_V4_USER_INPUT_DIALOG = "v4-user-input-dialog";
/** A v4 userInput option button (the dynamic suffix is optionId) */
export const TID_V4_USER_INPUT_OPTION = "v4-user-input-option";
/** The v4 userInput free-text input */
export const TID_V4_USER_INPUT_TEXT = "v4-user-input-text";
/** The v4 timeline "back to bottom" button (appears after bottom-following is released, anchored by virtual scrolling) */
export const TID_V4_TIMELINE_BOTTOM = "v4-timeline-bottom";
/** The v4 pane shell (a Layout/Focus layer wrapper, the dynamic suffix is paneId; data-focused marks the focused pane, split screen) */
export const TID_V4_PANE_SHELL = "v4-pane-shell";
/** The v4 split-pane-right button (pane header; phase one is "open split screen", phase two generalizes it to splitting) */
export const TID_V4_SPLIT_OPEN = "v4-split-open";
/** The v4 split-pane-down button (pane header, grid layout) */
export const TID_V4_SPLIT_DOWN = "v4-split-down";
/** The v4 close-pane button (non-primary pane header; phase one is "close split screen") */
export const TID_V4_SPLIT_CLOSE = "v4-split-close";
/** The v4 split-screen drag divider (pointer drag to adjust width; data-split-id marks the split node) */
export const TID_V4_SPLIT_DIVIDER = "v4-split-divider";
/** The workspace badge of the v4 pane header (a cross-workspace pane shows its ownership) */
export const TID_V4_PANE_WORKSPACE_BADGE = "v4-pane-workspace-badge";
/** The v4 timeline "load earlier" button (cursor pagination; appears when the first row of the window has not reached the first row of the total order) */
export const TID_V4_TIMELINE_LOAD_OLDER = "v4-timeline-load-older";
/** The v4 conversation turn global navigation rail (appears on wide screens with 2+ navigable turns) */
export const TID_V4_TURN_NAVIGATOR = "v4-turn-navigator";
/** A v4 conversation turn navigation item (the dynamic suffix is the render unit key) */
export const TID_V4_TURN_NAVIGATOR_ITEM = "v4-turn-navigator-item";
/** The v4 conversation turn navigation HoverCard preview (the dynamic suffix is the render unit key) */
export const TID_V4_TURN_NAVIGATOR_TOOLTIP = "v4-turn-navigator-tooltip";
/** The v4 subagent row drill-down toggle (the dynamic suffix is rowId; clickable only with a childSessionId) */
export const TID_V4_SUBAGENT_TOGGLE = "v4-subagent-toggle";
/** The v4 subagent drill-down mini timeline container (the dynamic suffix is childSessionId) */
export const TID_V4_SUBAGENT_DRILLDOWN = "v4-subagent-drilldown";
/** The v4 subagent drill-down "open in split screen" entry (the dynamic suffix is childSessionId) */
/** @deprecated the subagent details have moved to the right-side tabs; the constant is kept so old external tests do not fail to compile. */
export const TID_V4_SUBAGENT_OPEN_SPLIT = "v4-subagent-open-split";
export const TID_V4_SUBAGENT_OPEN_SIDE_PANE = "v4-subagent-open-side-pane";
/** The v4 userInput row attachment list (the dynamic suffix is rowId) */
export const TID_V4_ROW_ATTACHMENTS = "v4-row-attachments";

// Plugin store
/** The entry button in the Plugin settings page that goes to the plugin store (the store is a WorkspaceShell main view, not a settings section) */
export const TID_PLUGIN_STORE_BROWSE = "plugin-store-browse";

// Automations / scheduled tasks
export const TID_AUTOMATIONS_OPEN = "automations-open";
export const TID_AUTOMATIONS_LIST = "automations-list";
/** The status filter pill row shared by the scheduled / off-peak lists (All / In progress / Completed / Failed) */
export const TID_AUTOMATIONS_STATUS_FILTER = "automations-status-filter";
export const TID_AUTOMATION_CREATE_MENU = "automation-create-menu";
export const TID_AUTOMATION_CREATE_MANUALLY = "automation-create-manually";
export const TID_AUTOMATION_CARD = "automation-card";
// Off-peak tasks (off-peak, its own surface)
export const TID_OFFPEAK_CREATE_BUTTON = "offpeak-create-button";
export const TID_OFFPEAK_CARD = "offpeak-card";
/** Off-peak card footnote: the bound conversation title (created inside a conversation). */
export const TID_OFFPEAK_CARD_SESSION = "offpeak-card-session";
export const TID_OFFPEAK_CARD_MENU = "offpeak-card-menu";
export const TID_OFFPEAK_EDIT_VIEW = "offpeak-edit-view";
export const TID_OFFPEAK_EDIT_SUBMIT = "offpeak-edit-submit";
export const TID_OFFPEAK_FORM_TITLE = "offpeak-form-title";
export const TID_OFFPEAK_FORM_INSTRUCTIONS = "offpeak-form-instructions";
export const TID_OFFPEAK_ACTION_PAUSE = "offpeak-action-pause";
export const TID_OFFPEAK_ACTION_CONTINUE = "offpeak-action-continue";
export const TID_OFFPEAK_ACTION_DELETE = "offpeak-action-delete";
export const TID_OFFPEAK_TAB = "offpeak-tab";
export const TID_AUTOMATION_CARD_MENU = "automation-card-menu";
export const TID_AUTOMATION_ACTION_TOGGLE = "automation-action-toggle";
export const TID_AUTOMATION_ACTION_DELETE = "automation-action-delete";
export const TID_AUTOMATION_FORM_TITLE = "automation-form-title";
export const TID_AUTOMATION_FORM_PROMPT = "automation-form-prompt";
export const TID_AUTOMATION_FORM_SUBMIT = "automation-form-submit";
export const TID_AUTOMATION_RUN_NOW = "automation-run-now";
export const TID_AUTOMATION_EDIT_BACK = "automation-edit-back";
// Schedule builder / custom repeat / yearly month-day picker (stable e2e anchors)
export const TID_AUTOMATION_FREQUENCY_SELECT = "automation-frequency-select";
export const TID_AUTOMATION_FREQUENCY_OPTION = "automation-frequency-option";
export const TID_AUTOMATION_CUSTOM_UNIT_SELECT = "automation-custom-unit-select";
export const TID_AUTOMATION_CUSTOM_UNIT_OPTION = "automation-custom-unit-option";
export const TID_AUTOMATION_CUSTOM_INTERVAL_SELECT = "automation-custom-interval-select";
export const TID_AUTOMATION_CUSTOM_INTERVAL_INCREMENT = "automation-custom-interval-increment";
export const TID_AUTOMATION_CUSTOM_INTERVAL_DECREMENT = "automation-custom-interval-decrement";
export const TID_AUTOMATION_CUSTOM_INTERVAL_OPTION = "automation-custom-interval-option";
export const TID_AUTOMATION_CUSTOM_REPEAT_EDIT = "automation-custom-repeat-edit";
export const TID_AUTOMATION_CUSTOM_CONFIRM = "automation-custom-confirm";
export const TID_AUTOMATION_YEAR_MONTHDAY = "automation-year-monthday";
export const TID_AUTOMATION_YEAR_MONTH_OPTION = "automation-year-month-option";
export const TID_AUTOMATION_YEAR_DAY_OPTION = "automation-year-day-option";
export const TID_AUTOMATION_SCHEDULE_PREVIEW = "automation-schedule-preview";
export const TID_AUTOMATION_SCHEDULE_ADD = "automation-schedule-add";
export const TID_AUTOMATION_SCHEDULE_DELETE = "automation-schedule-delete";
export const TID_CRON_CREATE_CARD = "cron-create-card";
export const TID_CRON_CREATE_OPEN = "cron-create-open";
export const TID_OFFPEAK_CREATE_CARD = "offpeak-create-card";
export const TID_OFFPEAK_CREATE_OPEN = "offpeak-create-open";
export const TID_CONFIRM_DIALOG_CONFIRM = "confirm-dialog-confirm";

/** Generate a testid with a suffix for a dynamic element, such as file-tree-item-/home/user */
export function testId(base: string, suffix: string): string {
  return `${base}-${suffix}`;
}

/**
 * The test id of a project row menu / right-click action (the action id is edit / pin / delete / remove-entry / create-task /
 * files-<index> etc.). In the right-click menu, create-task and files-* carry a `context-` prefix, to tell them from the more menu.
 */
export function virtualProjectActionTestId(actionId: string, context = false): string {
  const scoped = context && (actionId.startsWith("files-") || actionId === "create-task");
  return `${TID_VIRTUAL_PROJECT_ACTION_PREFIX}-${scoped ? "context-" : ""}${actionId}`;
}

/** The manually claimable Start Plan banner above the left sidebar avatar. */
export const TID_MANUAL_CLAIM_PLAN_BANNER = "manual-claim-plan-banner";

/** The plugin UI sandbox card container and the webview inside it. */
export const TID_PLUGIN_UI_CARD = "plugin-ui-card";
export const TID_PLUGIN_UI_OPEN_SIDE_PANE = "plugin-ui-open-side-pane";
export const TID_PLUGIN_UI_WEBVIEW = "plugin-ui-webview";
export const TID_START_PLAN_RECOMMENDATION_DIALOG = "start-plan-recommendation-dialog";

/** The switch authorizing diagnostic logs for user feedback */
export const TID_FEEDBACK_LOGS_OPT_IN = "feedback-logs-opt-in";

/** Extension slots (docs/plugins/extension-host.md §6): the composer.status entry of the input box and the "Extensions" section of the start page. */
export const TID_EXTENSION_COMPOSER_STATUS = "extension-composer-status";
export const TID_SIDE_PANE_EXTENSIONS = "side-pane-extensions";
export const TID_SIDE_PANE_EXTENSIONS_STOPPED = "side-pane-extensions-stopped";
export const TID_SIDE_PANE_EXTENSION_PROBLEM = "side-pane-extension-problem";
/** Extension views (docs/plugins/extension-host.md §8): the view entries of the start page and the extension-view tab. */
export const TID_SIDE_PANE_EXTENSION_VIEW_ITEM = "side-pane-extension-view-item";
export const TID_EXTENSION_VIEW = "extension-view";
/**
 * The extension log console (docs/plugins/extension-host.md §16.8): the "Extension logs" row of the start page and the extension-logs tab.
 * Each row carries `data-seq`, `data-level`, `data-gen`, `data-plugin-id` (rows of the extension process and the supervisor have none).
 */
export const TID_SIDE_PANE_EXTENSION_LOGS_ITEM = "side-pane-extension-logs-item";
export const TID_EXTENSION_LOGS = "extension-logs";
export const TID_EXTENSION_LOGS_ROW = "extension-logs-row";
export const TID_EXTENSION_LOGS_SOURCE_FILTER = "extension-logs-source-filter";
export const TID_EXTENSION_LOGS_LEVEL_FILTER = "extension-logs-level-filter";
export const TID_EXTENSION_LOGS_AUTO_SCROLL = "extension-logs-auto-scroll";
export const TID_EXTENSION_LOGS_COPY = "extension-logs-copy";
export const TID_EXTENSION_LOGS_CLEAR = "extension-logs-clear";
/**
 * Extension authorization (docs/plugins/extension-host.md §17.7): the "Authorization needed" row of the start page (`data-side-pane-open-tab-item`
 * is `extension-grant:<pluginId>`), the authorization dialog and the enable confirmation (reuses ConfirmDialog, the confirm button is
 * TID_CONFIRM_DIALOG_CONFIRM), and the "Permissions" block of the plugin details page (with `data-plugin-id`, `data-grant-status`).
 */
export const TID_SIDE_PANE_EXTENSION_GRANT = "side-pane-extension-grant";
export const TID_EXTENSION_GRANT_DIALOG = "extension-grant-dialog";
export const TID_EXTENSION_ENABLE_CONFIRM_DIALOG = "extension-enable-confirm-dialog";
/**
 * The confirmation after installing from the plugin store and before activation (§17.7, P3b): the "Confirmation needed" row of the start page (`data-side-pane-open-tab-item`
 * is `extension-activation:<pluginId>`) and the confirmation box (the confirm button is TID_CONFIRM_DIALOG_CONFIRM, and cancel means "do not activate").
 */
export const TID_SIDE_PANE_EXTENSION_ACTIVATION = "side-pane-extension-activation";
export const TID_EXTENSION_ACTIVATION_DIALOG = "extension-activation-dialog";
export const TID_EXTENSION_PERMISSIONS = "extension-permissions";
export const TID_EXTENSION_PERMISSIONS_GRANT = "extension-permissions-grant";
export const TID_EXTENSION_PERMISSIONS_REVOKE = "extension-permissions-revoke";
/** The "System notifications" switch in the "Permissions" block of the plugin details page (§18.1 H8) */
export const TID_EXTENSION_PERMISSIONS_NOTIFICATIONS = "extension-permissions-notifications";
/** A row of "Recent operations": `data-capability`, `data-grant`. */
export const TID_EXTENSION_PERMISSIONS_ACTION = "extension-permissions-action";
/** The nav.primary slot entry of the left main navigation (docs/plugins/extension-host.md §16.4); `data-extension-item` is the entry's global id. */
export const TID_NAV_PRIMARY_ITEM = "nav-primary-slot-item";

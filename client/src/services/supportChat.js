// Human support chat: the existing Chatwoot website inbox, opened only from the Contact Us page.
// The SDK is loaded on the first click, with its floating launcher switched off (the AI assistant is the only
// floating chat). The website token is public by design: it identifies the inbox, it gives no access to it.
const BASE_URL = (import.meta.env.VITE_CHATWOOT_BASE_URL || '').replace(/\/+$/, '');
const WEBSITE_TOKEN = import.meta.env.VITE_CHATWOOT_WEBSITE_TOKEN || '';
const SCRIPT_ID = 'chatwoot-sdk';
const LOAD_TIMEOUT_MS = 20000;
// Chatwoot's own cookies in this browser: the visitor's chat token, and which customer it was last told about
const CHAT_COOKIE = 'cw_conversation';
const USER_COOKIE = `cw_user_${WEBSITE_TOKEN}`;

export const isSupportChatConfigured = Boolean(BASE_URL && WEBSITE_TOKEN);

const deleteCookie = (name) => {
  document.cookie = `${name}=; path=/; max-age=0; SameSite=Lax`;
};

// The token of this visitor's own conversation ('' when they have never used the chat or the form)
export const getChatToken = () => document.cookie.match(new RegExp(`(?:^|; )${CHAT_COOKIE}=([^;]+)`))?.[1] || '';

// After a contact form without an earlier conversation: the chat then opens that same conversation
export const saveChatToken = (token) => {
  if (!token || getChatToken()) return;
  deleteCookie(USER_COOKIE);
  document.cookie = `${CHAT_COOKIE}=${token}; path=/; max-age=${365 * 24 * 60 * 60}; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
};

let loading = null;

const load = () => {
  if (window.$chatwoot?.hasLoaded) return Promise.resolve();
  loading ??= new Promise((resolve, reject) => {
    const fail = () => reject(new Error('The support chat could not be loaded'));
    const timer = setTimeout(fail, LOAD_TIMEOUT_MS);
    window.addEventListener('chatwoot:ready', () => { clearTimeout(timer); resolve(); }, { once: true });

    if (document.getElementById(SCRIPT_ID)) return; // still loading after a timeout: just wait for it again
    window.chatwootSettings = {
      hideMessageBubble: true,
      showUnreadMessagesDialog: false, // otherwise the window opens by itself when there is an unread reply
      position: 'left',
      type: 'standard',
      locale: 'en',
      darkMode: 'light',
    };
    const script = document.createElement('script');
    script.id = SCRIPT_ID;
    script.src = `${BASE_URL}/packs/js/sdk.js`;
    script.async = true;
    script.onload = () => window.chatwootSDK?.run({ websiteToken: WEBSITE_TOKEN, baseUrl: BASE_URL });
    script.onerror = () => { clearTimeout(timer); script.remove(); fail(); }; // removed, so the next click tries again
    document.body.appendChild(script);
  }).catch((err) => { loading = null; throw err; });
  return loading;
};

/**
 * Opens the chat window.
 *   identity:    promise of the logged-in customer's signed identity, or null for guests
 *   stillWanted: asked after loading, because the visitor may have left the page meanwhile
 */
export const openSupportChat = async ({ identity = null, stillWanted = () => true } = {}) => {
  const [, customer] = await Promise.all([load(), identity]);
  if (!stillWanted()) return;
  if (customer) {
    window.$chatwoot.setUser(customer.identifier, { name: customer.name, email: customer.email, identifier_hash: customer.hash });
  }
  window.$chatwoot.toggle('open');
};

export const isSupportChatOpen = () => Boolean(window.$chatwoot?.isOpen);

export const closeSupportChat = () => {
  if (isSupportChatOpen()) window.$chatwoot.toggle('close');
};

// Logout: the next person using this browser must not see this customer's conversation
export const resetSupportChat = () => {
  if (window.$chatwoot?.hasLoaded) {
    window.$chatwoot.user = undefined; // the SDK would otherwise sign the same customer in again after the reset
    window.$chatwoot.reset();
  }
  deleteCookie(CHAT_COOKIE);
  deleteCookie(USER_COOKIE);
};

import { useEffect } from 'react';

// Chatwoot live chat (Stitchly customer support), self-hosted on the Azure VM.
// Loaded only on storefront pages and only when both build-time values are set, so local development and
// builds without Chatwoot are unaffected. The website token is public by design (it identifies the inbox).
const BASE_URL = (import.meta.env.VITE_CHATWOOT_BASE_URL || '').replace(/\/+$/, '');
const WEBSITE_TOKEN = import.meta.env.VITE_CHATWOOT_WEBSITE_TOKEN || '';
const SCRIPT_ID = 'chatwoot-sdk';

let wanted = false; // is a storefront page currently showing?

const setBubble = (show) => window.$chatwoot?.toggleBubbleVisibility?.(show ? 'show' : 'hide');

function ChatwootWidget() {
  useEffect(() => {
    if (!BASE_URL || !WEBSITE_TOKEN) return undefined;
    wanted = true;

    if (window.$chatwoot) {
      setBubble(true);
    } else if (!document.getElementById(SCRIPT_ID)) {
      // Bottom-left: the AI assistant launcher and the bag toast use the bottom-right corner
      window.chatwootSettings = { position: 'left', type: 'standard', launcherTitle: 'Chat with us', locale: 'en', darkMode: 'light' };
      window.addEventListener('chatwoot:ready', () => { if (!wanted) setBubble(false); }, { once: true });
      const script = document.createElement('script');
      script.id = SCRIPT_ID;
      script.src = `${BASE_URL}/packs/js/sdk.js`;
      script.async = true;
      script.onload = () => window.chatwootSDK?.run({ websiteToken: WEBSITE_TOKEN, baseUrl: BASE_URL });
      document.body.appendChild(script);
    }

    // Leaving the storefront (e.g. to the admin area): hide the bubble
    return () => { wanted = false; setBubble(false); };
  }, []);

  return null;
}

export default ChatwootWidget;

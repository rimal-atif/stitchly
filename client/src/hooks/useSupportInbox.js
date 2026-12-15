import { useQuery } from '@tanstack/react-query';
import { getSupportInbox } from '../services/api.js';
import { getChatToken, isSupportChatOpen } from '../services/supportChat.js';

export const SUPPORT_INBOX_KEY = ['support-inbox'];
export const EMPTY_INBOX = { conversation: false, unread: 0 };

/**
 * The visitor's Contact Us conversation: { conversation, unread } (replies from our team they have not read).
 * Checked when a page loads, every minute while the tab is visible, and when they come back to the tab.
 * Visitors who have never written to us cause no requests at all.
 */
function useSupportInbox() {
  const { data } = useQuery({
    queryKey: SUPPORT_INBOX_KEY,
    queryFn: async () => {
      const token = getChatToken();
      if (!token) return EMPTY_INBOX;
      const { conversation, unread } = await getSupportInbox(token);
      return { conversation, unread: isSupportChatOpen() ? 0 : unread };
    },
    staleTime: 15000,
    refetchInterval: 60000, // not while the tab is hidden (TanStack Query's default)
    refetchOnWindowFocus: true,
    retry: false, // only a hint: the next check comes soon enough
  });
  return data || EMPTY_INBOX;
}

export default useSupportInbox;

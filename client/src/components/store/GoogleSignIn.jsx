import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../context/AuthContext.jsx';
import { getErrorMessage, getFieldErrors, getGoogleSettings } from '../../services/api.js';
import PasswordField from './PasswordField.jsx';

const SCRIPT = 'https://accounts.google.com/gsi/client';
const KEY = ['google-sign-in'];

let loading = null;
const loadGoogle = () => {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => resolve(window.google.accounts.id);
    script.onerror = () => {
      loading = null;
      script.remove();
      reject(new Error('Google could not be loaded'));
    };
    document.head.append(script);
  });
  return loading;
};

/**
 * "Continue with Google" for the login and registration pages. Google draws the button and hands over a signed token, which the
 * server checks. Nothing is shown while the shop has no Google client ID, or when Google cannot be loaded. Closing Google's window
 * simply leaves the page as it was. Once signed in, the page redirects by itself.
 */
function GoogleSignIn() {
  const { loginWithGoogle } = useAuth();
  const queryClient = useQueryClient();
  const box = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState(null); // { credential, email } — an account with this address exists
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const { data } = useQuery({ queryKey: KEY, queryFn: getGoogleSettings, gcTime: 0, staleTime: 0, retry: 1, refetchInterval: 20 * 60e3 }); // a nonce is valid for 30 minutes
  const { enabled, clientId, nonce } = data || {};

  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    const onToken = async ({ credential }) => {
      if (!current) return;
      setError('');
      setBusy(true);
      try {
        await loginWithGoogle(credential);
      } catch (err) {
        if (!current) return;
        const email = getFieldErrors(err).link;
        if (email) setLink({ credential, email });
        else {
          setError(getErrorMessage(err, 'Google sign-in failed. Please try again.'));
          queryClient.invalidateQueries({ queryKey: KEY });
        }
      } finally {
        if (current) setBusy(false);
      }
    };
    loadGoogle()
      .then((google) => {
        if (!current || !box.current) return;
        google.initialize({ client_id: clientId, callback: onToken, nonce, ux_mode: 'popup', auto_select: false });
        const width = Math.max(200, Math.min(400, Math.floor(box.current.clientWidth)));
        box.current.replaceChildren();
        google.renderButton(box.current, { type: 'standard', theme: 'outline', size: 'large', shape: 'rectangular', text: 'continue_with', logo_alignment: 'center', width });
        setReady(true);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [enabled, clientId, nonce, loginWithGoogle, queryClient]);

  if (!enabled) return null;

  const connect = async (e) => {
    e.preventDefault();
    if (!password) {
      setPasswordError('Password is required');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await loginWithGoogle(link.credential, password);
    } catch (err) {
      const wrong = getFieldErrors(err).password;
      if (wrong) setPasswordError(wrong);
      else setError(getErrorMessage(err, 'Google could not be connected. Please try again.'));
      setBusy(false);
    }
  };
  const cancel = () => {
    setLink(null);
    setPassword('');
    setPasswordError('');
    setError('');
    queryClient.invalidateQueries({ queryKey: KEY });
  };

  return (
    <div className="google-sign-in">
      {ready && <p className="google-sign-in__or">or</p>}
      {error && <div className="form-alert" role="alert">{error}</div>}
      {link && (
        <form onSubmit={connect} noValidate>
          <p role="status">
            You already have an account with <strong>{link.email}</strong>. Enter its password once to connect Google.
          </p>
          <PasswordField
            id="google-link-password"
            label="Account password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setPasswordError('');
            }}
            error={passwordError}
          />
          <button type="submit" className="btn btn--primary btn--block" disabled={busy}>
            {busy ? 'Connecting…' : 'Connect and log in'}
          </button>
          <button type="button" className="btn btn--ghost btn--block" onClick={cancel} disabled={busy}>
            Cancel
          </button>
        </form>
      )}
      <div ref={box} className="google-sign-in__button" aria-busy={busy} hidden={Boolean(link)} />
    </div>
  );
}

export default GoogleSignIn;

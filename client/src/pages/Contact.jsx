import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../context/AuthContext.jsx';
import { CONTACT, SITE } from '../config/site.js';
import useSupportInbox, { SUPPORT_INBOX_KEY } from '../hooks/useSupportInbox.js';
import { getChatIdentity, getErrorMessage, getFieldErrors, sendContactForm } from '../services/api.js';
import { closeSupportChat, getChatToken, isSupportChatConfigured, openSupportChat, saveChatToken } from '../services/supportChat.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ORDER_NUMBER_REGEX = /^[A-Za-z0-9#-]*$/;
const EMPTY = { name: '', email: '', orderNumber: '', subject: '', message: '', faxNumber: '' };

// Same rules as the backend (server/services/contactFormService.js)
const validate = (form) => {
  const errors = {};
  if (form.name.trim().length < 2) errors.name = 'Please enter your name';
  if (!form.email.trim()) errors.email = 'Email is required';
  else if (!EMAIL_REGEX.test(form.email.trim())) errors.email = 'Please enter a valid email address';
  if (!ORDER_NUMBER_REGEX.test(form.orderNumber.trim())) errors.orderNumber = 'Please check the order number (for example STL-261128-7K3QD)';
  if (form.subject.trim().length < 3) errors.subject = 'Please enter a subject';
  if (form.message.trim().length < 10) errors.message = 'Please write a few more words (at least 10 characters)';
  return errors;
};

// Opens the existing Chatwoot conversation window; it closes again when the visitor leaves this page
function SupportChat() {
  const [state, setState] = useState('idle'); // idle | loading | open | error
  const { isCustomer } = useAuth();
  const queryClient = useQueryClient();
  const { conversation, unread } = useSupportInbox();
  const onPage = useRef(false);

  useEffect(() => {
    onPage.current = true;
    document.documentElement.classList.add('support-chat-page');
    const opened = () => {
      setState('open');
      queryClient.setQueryData(SUPPORT_INBOX_KEY, { conversation: true, unread: 0 });
    };
    const closed = () => {
      setState('idle');
      queryClient.invalidateQueries({ queryKey: SUPPORT_INBOX_KEY });
    };
    window.addEventListener('chatwoot:opened', opened);
    window.addEventListener('chatwoot:closed', closed);
    return () => {
      onPage.current = false;
      window.removeEventListener('chatwoot:opened', opened);
      window.removeEventListener('chatwoot:closed', closed);
      closeSupportChat();
      document.documentElement.classList.remove('support-chat-page');
    };
  }, [queryClient]);

  const toggle = async () => {
    if (state === 'open') {
      closeSupportChat();
      return;
    }
    setState('loading');
    try {
      await openSupportChat({
        // Without it (e.g. the request failed) the chat still works, as for a guest
        identity: isCustomer ? getChatIdentity().catch(() => null) : null,
        stillWanted: () => onPage.current,
      });
      setState('open');
    } catch {
      setState('error');
    }
  };

  const label = { loading: 'Opening the chat…', open: 'Close the chat', error: 'Try again' }[state]
    || (unread && `Read ${unread} new ${unread === 1 ? 'reply' : 'replies'}`)
    || (conversation ? 'Continue your conversation' : 'Start a Conversation');

  return (
    <section className="contact-chat" aria-labelledby="contact-chat-title">
      <p className="eyebrow">Human support</p>
      <h2 id="contact-chat-title">Chat with Our Support Team</h2>
      <p>
        Talk to a person from {SITE.name} about an order, a delivery, sizing or anything the assistant could not solve.
      </p>
      <ul>
        <li>Answered by our team, not by AI</li>
        <li>Usually replies within a few hours</li>
        <li>Leave your email in the chat and we will also email you our reply if you are away</li>
      </ul>
      {unread > 0 && state !== 'open' && (
        <p className="contact-chat__unread" role="status">
          Our team has replied to you.
        </p>
      )}
      {isSupportChatConfigured ? (
        <button type="button" className="btn btn--accent" onClick={toggle} disabled={state === 'loading'}>
          {label}
        </button>
      ) : (
        <p className="contact-chat__status" role="status">Live chat is not available right now. Please use the contact form.</p>
      )}
      {state === 'error' && (
        <p className="contact-chat__status" role="alert">
          The chat could not be opened. Please try again, or send us a message with the form.
        </p>
      )}
    </section>
  );
}

function ContactForm() {
  const { user, isCustomer } = useAuth();
  const queryClient = useQueryClient();
  const sending = useRef(false); // set at once, before React disables the button
  const [form, setForm] = useState(EMPTY);
  const [touched, setTouched] = useState({});
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState('');

  // Logged-in customers start with their own name and email (they can change them)
  const values = { ...form };
  if (isCustomer) for (const key of ['name', 'email']) if (!touched[key]) values[key] = user[key] || '';

  const set = (name) => (e) => {
    setForm((f) => ({ ...f, [name]: e.target.value }));
    setTouched((t) => ({ ...t, [name]: true }));
    if (errors[name]) setErrors((x) => ({ ...x, [name]: undefined }));
    if (formError) setFormError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (sending.current) return;
    const found = validate(values);
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`contact-${first}`)?.focus();
      return;
    }
    sending.current = true;
    setSubmitting(true);
    setFormError('');
    try {
      const { chatToken } = await sendContactForm(values, getChatToken());
      saveChatToken(chatToken); // the reply can then be read in the chat on this page
      queryClient.invalidateQueries({ queryKey: SUPPORT_INBOX_KEY });
      setSentTo(values.email.trim());
      setForm(EMPTY);
      setTouched({});
    } catch (err) {
      setErrors(getFieldErrors(err));
      setFormError(getErrorMessage(err, 'We could not send your message. Please try again.'));
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  };

  const field = (name, label, { as: Tag = 'input', ...props } = {}) => (
    <div className={`field ${errors[name] ? 'field--error' : ''}`}>
      <label htmlFor={`contact-${name}`}>{label}</label>
      <Tag
        id={`contact-${name}`}
        name={name}
        value={values[name]}
        onChange={set(name)}
        aria-invalid={Boolean(errors[name])}
        aria-describedby={errors[name] ? `contact-${name}-error` : undefined}
        {...props}
      />
      {errors[name] && <p className="field__error" id={`contact-${name}-error`}>{errors[name]}</p>}
    </div>
  );

  return (
    <section className="contact-form" aria-labelledby="contact-form-title">
      <p className="eyebrow">Leave a message</p>
      <h2 id="contact-form-title">Send us a message</h2>
      {sentTo ? (
        <div role="status">
          <p>
            Thank you. Your message has reached our support team. We will reply by email to{' '}
            <strong>{sentTo}</strong>, and you can also read our reply in the chat on this page.
          </p>
          <button type="button" className="btn btn--ghost" onClick={() => setSentTo('')}>
            Send another message
          </button>
        </div>
      ) : (
        <>
          <p>No time to chat? Write to us here and our team will reply by email.</p>
          {formError && <div className="form-alert" role="alert">{formError}</div>}
          <form onSubmit={handleSubmit} noValidate>
            <div className="form-row">
              {field('name', 'Name', { autoComplete: 'name', maxLength: 80 })}
              {field('email', 'Email', { type: 'email', autoComplete: 'email', maxLength: 120 })}
            </div>
            <div className="form-row">
              {field('subject', 'Subject', { maxLength: 120 })}
              {field('orderNumber', 'Order number (optional)', { maxLength: 40, placeholder: 'STL-…', autoComplete: 'off' })}
            </div>
            {field('message', 'Message', { as: 'textarea', rows: 6, maxLength: 2000 })}
            {/* Hidden from people and screen readers; only bots fill it in */}
            <div className="contact-form__extra" aria-hidden="true">
              <label htmlFor="contact-faxNumber">Leave this empty</label>
              <input id="contact-faxNumber" tabIndex={-1} autoComplete="off" value={form.faxNumber} onChange={set('faxNumber')} />
            </div>
            <button type="submit" className="btn btn--primary" disabled={submitting}>
              {submitting ? 'Sending…' : 'Send message'}
            </button>
          </form>
        </>
      )}
    </section>
  );
}

function Contact() {
  return (
    <div>
      <div className="shop-banner">
        <div className="container">
          <p className="eyebrow">Customer support</p>
          <h1 className="shop-banner__title">Contact Us</h1>
          <p className="shop-banner__text">Our team is here to help with your orders, deliveries and questions.</p>
        </div>
      </div>
      <div className="store-section">
        <div className="container">
          <div className="contact-grid">
            <SupportChat />
            <ContactForm />
          </div>
          <section className="contact-direct" aria-label="WhatsApp and email">
            <a href={`https://wa.me/${CONTACT.whatsapp.number}`} target="_blank" rel="noopener noreferrer">
              <span>WhatsApp</span>
              <strong>{CONTACT.whatsapp.display}</strong>
            </a>
            <a href={`mailto:${CONTACT.email}`}>
              <span>Email</span>
              <strong>{CONTACT.email}</strong>
            </a>
          </section>
          <aside className="contact-ai">
            <h2>Need an instant answer?</h2>
            <p>
              Our AI Boutique Assistant helps you find products, build an outfit and check an order at any time. Open it
              with the button in the bottom corner of any page.
            </p>
          </aside>
        </div>
      </div>
    </div>
  );
}

export default Contact;

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { customersApi, type CustomerLinkedItems } from '../services/api/customers';
import { phoneCallsApi } from '../services/api/phoneCalls';
import type { PhoneCall } from '../types';

interface LinkedState { key: string; items: CustomerLinkedItems | null; loading: boolean; error: string }

/**
 * Documents / meetings / payments / custom-table records of the customer (one server request reads all of them - see customersApi.getLinkedItems).
 * Loaded the first time one of those layers opens, and again when the customer's contacts or linked records change; `reload` forces it.
 * One attempt per key: a failed request is not retried by itself (the layer shows a "try again" button) - no request loop on a down server.
 */
export function useCustomerLinkedItems(opts: { active: boolean; org: string; customerId: string; recordIds: string[]; contactsKey: string }) {
  const { active, org, customerId, recordIds, contactsKey } = opts;
  const key = useMemo(() => (customerId ? `${customerId}|${contactsKey}|${recordIds.join(',')}` : ''), [customerId, contactsKey, recordIds]);
  const [state, setState] = useState<LinkedState>({ key: '', items: null, loading: false, error: '' });
  const attempted = useRef('');
  const keyRef = useRef(key);
  keyRef.current = key;
  const idsRef = useRef(recordIds);
  idsRef.current = recordIds;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const run = useCallback((forKey: string) => {
    setState({ key: forKey, items: null, loading: true, error: '' });
    customersApi.getLinkedItems(org, customerId, idsRef.current)
      .then((items) => { if (alive.current && keyRef.current === forKey) setState({ key: forKey, items, loading: false, error: '' }); })
      .catch((e) => {
        if (alive.current && keyRef.current === forKey) setState({ key: forKey, items: null, loading: false, error: String(e?.response?.data?.message || e?.message || 'error') });
      });
  }, [org, customerId]);

  useEffect(() => {
    if (!active || !org || !key || attempted.current === key) return;
    attempted.current = key;
    run(key);
  }, [active, org, key, run]);

  const reload = useCallback(() => {
    if (!keyRef.current) return;
    attempted.current = keyRef.current;
    run(keyRef.current);
  }, [run]);

  const current = state.key === key;
  return {
    items: current ? state.items : null,
    loading: current ? state.loading : active && !!key,
    error: current ? state.error : '',
    reload,
  };
}

interface CallsState { key: string; calls: PhoneCall[]; loading: boolean; error: boolean }

/** Office-number calls of all the customer's phones (the contacts' + the customer's own), merged, newest first. Loaded when the calls layer opens. */
export function useCustomerCalls(opts: { active: boolean; org: string; phones: string[] }) {
  const { active, org, phones } = opts;
  const key = useMemo(() => phones.join(','), [phones]);
  const [state, setState] = useState<CallsState>({ key: '', calls: [], loading: false, error: false });
  const attempted = useRef('');
  const keyRef = useRef(key);
  keyRef.current = key;
  const phonesRef = useRef(phones);
  phonesRef.current = phones;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const run = useCallback((forKey: string) => {
    setState({ key: forKey, calls: [], loading: true, error: false });
    Promise.allSettled(phonesRef.current.map((p) => phoneCallsApi.getCallsByContact(org, p))).then((results) => {
      if (!alive.current || keyRef.current !== forKey) return;
      const seen = new Set<string>();
      const calls: PhoneCall[] = [];
      results.forEach((r) => {
        if (r.status !== 'fulfilled') return;
        r.value.forEach((c) => {
          const id = c.id || c.callId;
          if (id && seen.has(id)) return;
          if (id) seen.add(id);
          calls.push(c);
        });
      });
      calls.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      const failed = results.length > 0 && results.every((r) => r.status === 'rejected');
      setState({ key: forKey, calls, loading: false, error: failed });
    });
  }, [org]);

  useEffect(() => {
    if (!active || !org || !key || attempted.current === key) return;
    attempted.current = key;
    run(key);
  }, [active, org, key, run]);

  const reload = useCallback(() => {
    if (!keyRef.current) return;
    attempted.current = keyRef.current;
    run(keyRef.current);
  }, [run]);

  const current = state.key === key;
  // `loaded`: the calls are known (no phone at all = nothing to read = known to be none). Until then the count of the layer stays blank.
  return {
    calls: current ? state.calls : [],
    loading: current ? state.loading : active && !!key,
    error: current ? state.error : false,
    loaded: current && !state.loading && !state.error,
    reload,
  };
}

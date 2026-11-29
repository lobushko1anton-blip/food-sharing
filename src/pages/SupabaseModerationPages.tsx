import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { DishReadError } from '../components/dishes/DishReadStatus';
import { SupabaseDishImage } from '../components/dishes/SupabaseDishImage';
import { useAuth } from '../context/AuthContext';
import { useSupabaseDishRead } from '../hooks/useSupabaseDishRead';
import {
  supabaseModerationService, SupabaseReviewModerationError, type SupabaseDecisionRequest,
  type SupabaseModerationDecision, type SupabaseModerationDishWithPhotos,
} from '../services/supabaseModerationService';
import { publicDishPhotos, toPublicDish } from '../services/supabasePublicCatalog';
import { ModerationDetailsView, ModerationDishUnavailable, type ModerationFeedback } from './ModerationDetailsPage';
import { ModerationQueueView } from './ModerationPage';

const pageSize = 100;
const { listQueue, getDish, getSellerNames, listDecisionHistory, prepareDecision, submitDecision } = supabaseModerationService;
type ReadOptions = { accountId: string; signal: AbortSignal };

async function readAll<T extends { id: string }>(read: (offset: number) => Promise<T[]>, signal: AbortSignal) {
  const items = new Map<string, T>();
  for (let offset = 0; ; offset += pageSize) {
    signal.throwIfAborted();
    const rows = await read(offset);
    signal.throwIfAborted();
    for (const row of rows) if (!items.has(row.id)) items.set(row.id, row);
    if (rows.length < pageSize) return [...items.values()];
  }
}

async function readLatestDecisions(dishIds: Set<string>, options: ReadOptions) {
  const latest = new Map<string, SupabaseModerationDecision>();
  for (let offset = 0; latest.size < dishIds.size; offset += pageSize) {
    options.signal.throwIfAborted();
    const rows = await listDecisionHistory(undefined, { offset, limit: pageSize }, options);
    for (const row of rows) {
      if (dishIds.has(row.dishId) && !latest.has(row.dishId)) latest.set(row.dishId, row);
    }
    if (rows.length < pageSize) break;
  }
  return latest;
}

export async function loadModerationQueue(accountId: string, signal: AbortSignal) {
  const options = { accountId, signal };
  const rows = await readAll(offset => listQueue({ status: 'all', offset, limit: pageSize }, options), signal);
  const [names, latest] = await Promise.all([
    getSellerNames(rows.map(row => row.ownerId), options),
    readLatestDecisions(new Set(rows.map(row => row.id)), options),
  ]);
  const items = rows.map(row => ({
    dish: toPublicDish(row, { sellerDisplayName: names.get(row.ownerId) ?? null }),
    latestDecision: latest.get(row.id),
  }));
  return { items, photos: new Map(rows.map(row => [row.id, publicDishPhotos(row)[0]])) };
}

export function SupabaseModerationPage() {
  const { user } = useAuth();
  return user?.role === 'moderator' ? <ModerationQueue key={user.id} accountId={user.id} /> : null;
}

function ModerationQueue({ accountId }: { accountId: string }) {
  const read = useCallback((signal: AbortSignal) => loadModerationQueue(accountId, signal), [accountId]);
  const { state, retry } = useSupabaseDishRead(read);
  const data = state.status === 'ready' ? state.data : null;
  return <ModerationQueueView items={data?.items ?? null} refresh={retry} loading={state.status === 'loading'}
    status={state.status === 'loading' ? <p role="status" className="panel">Завантажуємо чергу модерації…</p>
      : state.status === 'error' ? <DishReadError retry={retry} message="Не вдалося завантажити чергу модерації." /> : undefined}
    renderPhoto={dish => <SupabaseDishImage photo={data?.photos.get(dish.id)} alt={dish.title} className="h-full w-full" />}
  />;
}

async function readModerationDish(id: string, options: ReadOptions) {
  const row = await getDish(id, options);
  if (!row) return null;
  const [names, history] = await Promise.all([
    getSellerNames([row.ownerId], options),
    readAll(offset => listDecisionHistory(id, { offset, limit: pageSize }, options), options.signal),
  ]);
  return { row, sellerName: names.get(row.ownerId) ?? null, history };
}

export function SupabaseModerationDetailsPage() {
  const { user } = useAuth();
  const { id } = useParams<{ id: string }>();
  return user?.role === 'moderator' && id ? <ModerationDetails key={`${user.id}:${id}`} accountId={user.id} id={id} /> : null;
}

function ModerationDetails({ accountId, id }: { accountId: string; id: string }) {
  const read = useCallback((signal: AbortSignal) => readModerationDish(id, { accountId, signal }), [accountId, id]);
  const { state, retry } = useSupabaseDishRead(read);
  if (state.status === 'loading') return <p role="status" className="panel">Завантажуємо оголошення…</p>;
  if (state.status === 'error') return <DishReadError retry={retry} message="Не вдалося завантажити оголошення." />;
  return state.data ? <LoadedModerationDetails initial={state.data} accountId={accountId} /> : <ModerationDishUnavailable />;
}

type Snapshot = { row: SupabaseModerationDishWithPhotos; sellerName: string | null; history: SupabaseModerationDecision[] };

function LoadedModerationDetails({ initial, accountId }: { initial: Snapshot; accountId: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(initial);
  const [rejectReason, setRejectReason] = useState('');
  const [feedback, setFeedback] = useState<ModerationFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [pending, setPending] = useState<SupabaseDecisionRequest | null>(null);
  const inFlight = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  async function reload(id: string, signal: AbortSignal) {
    try {
      const current = await readModerationDish(id, { accountId, signal });
      if (signal.aborted) return;
      setSnapshot(current);
      setNeedsRefresh(false);
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof SupabaseReviewModerationError && ['forbidden', 'account_changed', 'unauthenticated'].includes(cause.code)) {
        setSnapshot(null);
      } else setNeedsRefresh(true);
    }
  }

  async function decide(action?: 'approve' | 'reject') {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || !snapshot || inFlight.current || needsRefresh) return;
    const { id: dishId, submissionId, status } = snapshot.row;
    if (!pending && (!action || status !== 'pending' || !submissionId)) return;
    const reason = rejectReason.trim();
    if (!pending && action === 'reject' && !reason) {
      setFeedback({ type: 'error', text: 'Вкажіть обов’язкову причину відхилення оголошення.' });
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    let request = pending;
    try {
      if (!request && submissionId) {
        request = await prepareDecision(action === 'reject' ? { action, dishId, submissionId, reason }
          : { action: 'approve', dishId, submissionId }, { accountId, signal });
      }
      if (!request || signal.aborted) return;
      const decision = await submitDecision(request, signal);
      if (signal.aborted) return;
      setPending(null);
      setSnapshot({ ...snapshot, row: { ...snapshot.row, ...decision } });
      setRejectReason('');
      setFeedback({ type: 'success', text: request.action === 'approve' ? 'Оголошення схвалено та опубліковано в каталозі.'
        : 'Оголошення відхилено. Причину збережено для кухаря.' });
      await reload(dishId, signal);
    } catch (cause) {
      if (signal.aborted) return;
      const failure = cause instanceof SupabaseReviewModerationError ? cause : null;
      setFeedback({ type: 'error', text: failure?.message ?? 'Не вдалося виконати рішення модератора.' });
      const code = failure?.code;
      if (code === 'account_changed' || code === 'unauthenticated' || code === 'forbidden') {
        setSnapshot(null);
      } else if (request && (!failure || failure.outcomeUnknown)) {
        setPending(request);
      } else {
        setPending(null);
        if (code && ['stale_submission', 'dish_status_changed', 'not_found', 'dish_incomplete', 'idempotency_conflict'].includes(code)) {
          if (code !== 'dish_incomplete') setRejectReason('');
          await reload(dishId, signal);
        }
      }
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  async function refresh() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || !snapshot || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await reload(snapshot.row.id, signal);
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  if (!snapshot) return <ModerationDishUnavailable />;
  const { row, sellerName, history } = snapshot;
  const dish = toPublicDish(row, { sellerDisplayName: sellerName });
  const reject = (event: FormEvent) => {
    event.preventDefault();
    void decide('reject');
  };
  const extraAction = pending || needsRefresh ? <div className="mt-4 space-y-2">
    {needsRefresh && <p role="alert" className="text-sm">Не вдалося оновити дані оголошення.</p>}
    <button type="button" className="btn-brand w-full disabled:opacity-50" disabled={busy}
      onClick={() => void (pending ? decide() : refresh())}>
      {pending ? 'Повторити рішення' : 'Оновити дані'}
    </button>
  </div> : undefined;
  return <ModerationDetailsView dish={dish} history={history} feedback={feedback} rejectReason={rejectReason}
    setRejectReason={setRejectReason} approve={() => void decide('approve')} reject={reject}
    locked={busy || pending !== null || needsRefresh || (row.status === 'pending' && !row.submissionId)} extraAction={extraAction}
    photo={<SupabaseDishImage photo={publicDishPhotos(row)[0]} alt={dish.title} className="h-full w-full" lazy={false} />}
  />;
}

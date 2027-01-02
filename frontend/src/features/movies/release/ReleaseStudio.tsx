import { useEffect, useRef, useState } from 'react';
import { AuthenticationSupersededError } from '../../../lib/api/client';
import { useQuery } from '@tanstack/react-query';
import { Button, LinkButton } from '../../../components/Button';
import { vietnameseStrings as strings } from '../../../strings/vi';
import { useApiClient } from '../../auth/AuthContext';
import type { AdminEpisode } from '../catalogAdminApi';
import { AdminPoster } from '../components/AdminPoster';
import VietsubPanel from '../vietsub/VietsubPanel';
import { PreviewComparison, createComparison } from '../vietsub/comparison';
import Confirmation from './Confirmation';
import { canConvert, lostAccess, ReleaseApi, type Action, type Asset, type Catalog, type Timeline } from './releaseApi';

interface Props {
  catalog: Catalog;
  episode?: AdminEpisode;
  close: () => void;
  refresh: (reopen?: (items: AdminEpisode[]) => void) => Promise<void>;
}

function episodeName(ep: AdminEpisode) {
  return ['Tập ' + ep.ordinal, ep.name].filter(Boolean).join(' · ');
}

function description(asset: Asset) {
  const seconds = asset.durationSeconds;
  return [asset.width && asset.height && asset.width + ' × ' + asset.height,
    seconds && Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'),
    asset.codec, new Date(asset.createdAt).toLocaleString('vi-VN')].filter(Boolean).join(' · ');
}

function name(index: number) {
  return 'Bản ' + (index < 26 ? String.fromCharCode(65 + index) : String(index + 1));
}

type Mode = 'preview' | 'review' | 'markers';

function Versions({ catalog, episode, refresh, close }: Props & { episode: AdminEpisode }) {
  const { title } = catalog;
  const client = useApiClient();
  const [view, open] = useState<{ asset: Asset; mode: Mode }>();
  const [comparison] = useState(createComparison);
  const [target, select] = useState<string>();
  const [actions, review] = useState<Action[]>();
  const [locked, lock] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const active = episode.currentReadyAssetId;
  const film = title.contentType === 'MOVIE';
  const draft = (film ? title.status : episode.status) === 'DRAFT';

  const auth = client.getAuthenticationSnapshot();
  const inventory = useQuery({
    queryKey: ['studio-versions', auth?.userId, auth?.generation, episode],
    enabled: !!auth && !actions && !view,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal, queryKey }) => {
      const current = client.getAuthenticationSnapshot();
      if (!current || current.userId !== queryKey[1] || current.generation !== queryKey[2]) {
        throw new AuthenticationSupersededError();
      }
      return new ReleaseApi(client, current, signal).inventory(episode);
    }
  });
  const error = !auth || lostAccess(inventory.error) ? 'Phiên hoặc quyền của bạn đã thay đổi.'
    : inventory.error ? 'Chưa đọc được danh sách nhất quán. Hãy tải lại.' : '';
  const assets = inventory.isFetching && !view ? undefined : inventory.data;
  useEffect(() => {
    if (!actions && !view) heading.current?.focus();
  }, [view, actions]);

  const ordered = [...(assets ?? [])].reverse().sort((a, b) =>
    Number(b.active) - Number(a.active) || Number(b.candidate) - Number(a.candidate));
  const ready = ordered.filter(row => row.status === 'READY' && !row.retired);
  if (view) {
    const assetId = view.asset.id;
    const selected = { ...episode, currentReadyAssetId: assetId };
    return <PreviewComparison.Provider value={comparison}>
      <VietsubPanel key={assetId} title={title.title} titleCode={title.slug} releaseYear={title.releaseYear}
        episodes={[selected]} initial={selected} mode={view.mode} onModeChange={mode => open({ ...view, mode })}
        movieStatus={assetId === active ? (film ? title.status : episode.status) : 'DRAFT'}
        versions={{ current: assetId, episodes: catalog.episodes, retired: view.asset.retired,
          options: (view.asset.retired ? [view.asset] : ready).map(asset => ({
            id: asset.id, name: name(ordered.indexOf(asset)), summary: description(asset), active: asset.active
          })),
          switchTo: id => {
            const asset = ready.find(item => item.id === id);
            if (!asset) return;
            comparison.switchTo(id);
            open({ asset, mode: 'preview' });
          } }}
        refresh={reopen => refresh(items => reopen?.(items.map(item => item.id === episode.id
          ? { ...item, currentReadyAssetId: assetId } : item)))} close={() => {
            comparison.clear();
            open(undefined);
          }} />
    </PreviewComparison.Provider>;
  }

  const activate = (row: Asset, timeline: Timeline) =>
    review([{ kind: 'activate', episode, target: row.id, timeline }]);
  const card = (asset: Asset) => {
    const playback = asset.status === 'READY' && !asset.retired;
    const label = asset.active ? draft ? 'Đã chọn · Nháp' : 'Được chọn' : asset.candidate ? 'Ứng viên'
      : asset.retired ? 'Đã ngừng sử dụng' : playback ? 'Bản đã dùng' : 'Lịch sử xử lý';
    const status = asset.status === 'READY' ? 'Sẵn sàng'
      : strings.videoStatuses[asset.status as keyof typeof strings.videoStatuses] ?? 'Đã hủy';
    const id = name(ordered.indexOf(asset));
    return <article key={asset.id} className={'grid min-w-0 gap-3 rounded-panel border bg-surface p-4 sm:p-5 '
      + (asset.active ? 'border-accent' : 'border-line')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xl font-semibold">{id} · {label}</h3>
        <span className="rounded-full border border-line px-3 py-1 text-sm">{status}</span>
      </div>
      <p className="text-text-muted">{description(asset)}</p>
      <p className="text-xs text-text-muted">Mã video · {asset.id}</p>
      {asset.retired && <Button variant="secondary" onClick={() => open({ asset, mode: 'review' })}>
        Quản lý phụ đề · {id}
      </Button>}
      {playback && <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => open({ asset, mode: 'preview' })}>Xem thử {id}</Button>
        <Button variant="secondary" onClick={() => open({ asset, mode: 'review' })}>Vietsub · {id}</Button>
        <Button variant="secondary" onClick={() => open({ asset, mode: 'markers' })}>Mốc và chương · {id}</Button>
        {!asset.active && <Button onClick={() => active ? select(asset.id) : activate(asset, 'NEW')}>
          {asset.candidate ? 'Chọn bản phát' : 'Khôi phục bản này'}
        </Button>}
        {asset.active && draft && (film || title.status === 'PUBLISHED') && <Button
          onClick={() => review([{ kind: 'publish', episode: film ? undefined : episode }])}>
          Kiểm tra để công khai
        </Button>}
        {asset.active && title.status === 'PUBLISHED' && episode.status === 'PUBLISHED' &&
          <LinkButton variant="ghost" to={'/titles/' + title.id}>Trang người xem</LinkButton>}
      </div>}
      {asset.id === target && <fieldset className="grid gap-3 border-t border-line pt-3">
        <legend className="font-semibold">So sánh với bản đang chọn</legend>
        <p>Cùng bản cắt giữ tiến độ và có thể chuyển phụ đề. Bản cắt mới bắt đầu lại và bỏ phụ đề kế thừa.
          Hãy xem tác động trước khi xác nhận.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => activate(asset, 'SAME')}>Cùng bản cắt</Button>
          <Button variant="secondary" onClick={() => activate(asset, 'NEW')}>Bản cắt mới</Button>
          <Button variant="ghost" onClick={() => select(undefined)}>Hủy</Button>
        </div>
      </fieldset>}
    </article>;
  };
  const history = ordered.filter(row => !row.active && !row.candidate);
  return <section className="grid min-w-0 grid-cols-1 gap-5 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-4">
      <AdminPoster movie={title} />
      <div className="min-w-0 flex-1">
        <strong>{title.title}</strong>
        <p className="text-sm text-text-muted">{episodeName(episode)} · {title.slug}</p>
      </div>
      <Button variant="secondary" disabled={locked} onClick={close}>Tập phim</Button>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
      <div>
        <p className="text-sm font-semibold text-accent">Kích hoạt và khôi phục</p>
        <h1 tabIndex={-1} ref={heading} className="text-page font-semibold">Phiên bản của tập</h1>
      </div>
      {!actions && <LinkButton to={'/admin/titles/' + title.id + '/episodes/' + episode.id + '/video'}>
        Thêm bản mới
      </LinkButton>}
    </div>
    {actions ? <Confirmation catalog={catalog} actions={actions} refresh={refresh} lock={lock}
      close={() => {
        review(undefined);
        select(undefined);
      }} /> : <>
      <p className="rounded-panel border border-accent/50 bg-accent/5 p-4">
        {active ? 'Tải bản mới không thay đổi bản đã chọn.' : 'Chưa chọn bản phát. Hãy xem thử và duyệt Vietsub trước.'}
        {' '}Chọn bản phát và công khai là hai thao tác riêng.
      </p>
      {error ? <div role="alert">
        <p>{error}</p>
        <Button variant="secondary" onClick={() => void refresh().then(() => inventory.refetch())
          .catch(() => undefined)}>Tải lại</Button>
      </div> : !assets ? <p role="status">Đang tải các phiên bản…</p> : <>
        {!assets.length && <p>Chưa có video cho tập này.</p>}
        {ordered.filter(row => row.active || row.candidate).map(card)}
        {!!history.length && <details className="grid gap-3">
          <summary className="cursor-pointer font-semibold">Lịch sử phiên bản · {history.length}</summary>
          <div className="mt-3 grid gap-3">{history.map(card)}</div>
        </details>}
      </>}
    </>}
  </section>;
}

function ReleaseList({ catalog, close, refresh }: Props) {
  const { title, episodes } = catalog;
  const [pass, change] = useState<'activate' | 'publish'>('activate');
  const [selection, select] = useState<Set<string>>(new Set());
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [actions, review] = useState<Action[]>();
  const [locked, lock] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const movie = title.contentType === 'MOVIE';
  const selected = episodes.filter(row => selection.has(row.id));
  const publish = pass === 'publish';
  const eligible = (row: AdminEpisode) => (movie ? title.status : row.status) === 'DRAFT'
    && (publish ? !!row.currentReadyAssetId : !row.currentReadyAssetId && !!row.candidateCount);
  const selectPass = (stage: typeof pass) => {
    change(stage);
    select(new Set());
    setTargets({});
  };
  useEffect(() => {
    if (!actions) heading.current?.focus();
  }, [actions]);
  return <section className="grid min-w-0 grid-cols-1 gap-4 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="text-sm text-accent">{title.title}</p>
        <h1 ref={heading} tabIndex={-1} className="text-page font-semibold">Chọn bản và công khai</h1>
      </div>
      <Button variant="secondary" disabled={locked} onClick={close}>Tập phim</Button>
    </div>
    {actions ? <Confirmation catalog={catalog} actions={actions} lock={lock} refresh={refresh}
      choose={(episode, asset) => {
        setTargets({ ...targets, [episode]: asset });
        review(undefined);
      }} close={() => {
        review(undefined);
        selectPass(pass);
      }} /> : <>
      <div className="flex flex-wrap gap-2">
        {title.status === 'DRAFT' && <Button onClick={() => review([{ kind: 'publish' }])}>
          Kiểm tra công khai {movie ? 'phim lẻ' : 'tựa'}
        </Button>}
        {canConvert(catalog) && <Button variant="secondary"
          onClick={() => review([{ kind: 'convert', episode: episodes[0] }])}>Chuyển thành phim lẻ</Button>}
      </div>
      {!movie && <div className="flex flex-wrap gap-2">
        <Button variant={publish ? 'secondary' : 'primary'} aria-pressed={!publish} onClick={() => selectPass('activate')}>
          1 · Chọn bản lần đầu
        </Button>
        <Button variant={publish ? 'primary' : 'secondary'} aria-pressed={publish} onClick={() => selectPass('publish')}>
          2 · Công khai tập
        </Button>
      </div>}
      <p>{publish ? 'Chỉ công khai tập nháp đã có bản phát đủ điều kiện. Tựa phải được công khai trước.'
        : 'Chỉ chọn lần đầu cho bản nháp. Mỗi tập bắt đầu với tiến độ mới và vẫn là nháp sau khi chọn.'}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => select(new Set(episodes.filter(eligible).map(ep => ep.id)))}>
          Chọn tất cả trên mọi trang
        </Button>
        <Button variant="ghost" onClick={() => select(new Set())}>Bỏ chọn</Button>
      </div>
      {episodes.map(row => <label key={row.id} className="flex items-start gap-3 rounded-panel border border-line p-4">
        <input type="checkbox" className="mt-1" checked={selection.has(row.id)} disabled={!eligible(row)}
          onChange={event => {
            const next = new Set(selection);
            if (event.target.checked) next.add(row.id);
            else next.delete(row.id);
            select(next);
          }} />
        <span>{episodeName(row)}
          <span className="block text-sm text-text-muted">
            {strings.catalogStatuses[movie ? title.status as AdminEpisode['status'] : row.status]} · {row.currentReadyAssetId
              ? 'Đã chọn ' + row.currentReadyAssetId : (row.candidateCount ?? 0) + ' ứng viên'}
            {!publish && targets[row.id] && ' · Bản đích ' + targets[row.id]}
          </span>
        </span>
      </label>)}
      <div><Button disabled={!selected.length || selected.length !== selection.size} onClick={() => {
        review(selected.map(episode => publish ? { kind: 'publish', episode }
          : { kind: 'activate', episode, timeline: 'NEW', firstOnly: true, target: targets[episode.id] }));
      }}>Kiểm tra trước khi xác nhận · {selected.length}</Button></div>
    </>}
  </section>;
}

export default function ReleaseStudio(props: Props) {
  return props.episode ? <Versions {...props} episode={props.episode} /> : <ReleaseList {...props} />;
}

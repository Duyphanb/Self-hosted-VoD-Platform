export function AccountInitial({ name }: { name?: string }) {
  return <span aria-hidden="true" className="account-initial">{Array.from(name?.trim() ?? '')[0] ?? '●'}</span>;
}

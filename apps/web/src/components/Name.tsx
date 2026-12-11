import { useName, useRealName } from '../lib/names';

/** nome di una persona (col mio soprannome, se l'ho impostato); passandoci sopra si vede il nome vero */
export function Name({ userId, fallback, className }: { userId?: string; fallback: string; className?: string }) {
  const name = useName(userId, fallback);
  const real = useRealName(userId);
  return (
    <span className={className} title={real ? `Si chiama «${real}»` : undefined}>
      {name}
    </span>
  );
}

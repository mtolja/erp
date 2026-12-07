import { useI18n } from '../i18n/i18n';

export function Placeholder({ hr, en }: { hr: string; en: string }) {
  const { L } = useI18n();
  return (
    <div className="head">
      <div>
        <h1>{L(hr, en)}</h1>
        <p>{L('Ovaj zaslon dolazi u jednom od sljedećih koraka izgradnje.', 'This screen arrives in a later build step.')}</p>
      </div>
    </div>
  );
}

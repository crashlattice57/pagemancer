import { useState } from 'preact/hooks';
import { validField, type BoundComponent, type ComponentField } from '../engine/components.ts';
import type { SourceEntry } from '../engine/live-types.ts';
import { editedText } from './live-store.ts';
import { Btn, Field } from './ui.tsx';

const sent = new WeakMap<Element, string>();

/** React, Vue and other renderers own their DOM. Send data and let the site update itself. */
export function previewComponents(doc: Document | null, components: Map<string, BoundComponent>, force = false) {
  if (!doc || !components.size) return;
  for (const el of doc.querySelectorAll<HTMLElement>('[data-pagemancer-component], [data-pagemancer-layout]')) {
    const layout = el.dataset.pagemancerLayout;
    const component = components.get(layout ?? el.dataset.pagemancerComponent!);
    if (!component || (component.fields[0].type === 'order') !== !!layout) continue;
    const detail = Object.fromEntries(component.controls.map(({ field, entry }) => [field.key, editedText(entry) ?? entry.text]));
    const key = JSON.stringify(detail);
    if (!force && sent.get(el) === key) continue;
    sent.set(el, key);
    el.dispatchEvent(new CustomEvent('pagemancer:preview', { detail }));
  }
}

function Control({ field, entry, change, finish }: {
  field: ComponentField; entry: SourceEntry; change: (entry: SourceEntry, text: string) => void; finish: () => void;
}) {
  const saved = editedText(entry) ?? entry.text;
  const [blank, setBlank] = useState(false);
  const props = {
    'aria-label': field.label, class: 'input', value: blank ? '' : saved, maxLength: field.maxLength,
    onInput: (ev: Event) => {
      const next = (ev.currentTarget as HTMLInputElement).value;
      setBlank(!next.trim());
      if (validField(field, next)) change(entry, next);
    },
    onBlur: () => { setBlank(false); finish(); },
  };
  return (
    <Field label={field.label} hint={blank ? 'Enter a value or leave the field to keep the previous one.' : undefined}>
      {field.type === 'select'
        ? <select {...props}>{field.options!.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
        : field.type === 'textarea' ? <textarea {...props} rows={3} />
          : field.type === 'time' ? <input {...props} type="time" /> : <input {...props} type="text" />}
    </Field>
  );
}

export function ComponentPanel({ component, change, finish, close }: {
  component: BoundComponent; change: (entry: SourceEntry, text: string) => void; finish: () => void; close: () => void;
}) {
  return (
    <aside class="ed-panel component-panel" aria-label={component.label}>
      <header>
        <h2>{component.label}</h2>
        <Btn size="sm" kind="primary" icon="check" onClick={close}>Done</Btn>
      </header>
      <div class="content">
        <p class="small muted">Preview your changes here. Visitors see them after you publish.</p>
        {component.controls.map(({ field, entry }, i) => (
          <div class="col" key={field.key}>
            {field.group && field.group !== component.fields[i - 1]?.group ? <h3>{field.group}</h3> : null}
            <Control field={field} entry={entry} change={change} finish={finish} />
          </div>
        ))}
      </div>
    </aside>
  );
}

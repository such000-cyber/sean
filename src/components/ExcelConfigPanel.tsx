import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import type { Device, Client, DeviceDependency, DeviceClientWithClient, Reading, Supplier, SupplierInvoice } from '@/lib/supabase';
import {
  EXCEL_CONFIG_COMPANY_ID,
  EXCEL_MONTH_CONFIGS,
  ELECTRICITY_GROUP_BY_BUILDING,
  WATER_GROUP_INDUSTRIAL,
  WATER_GROUP_POTABLE,
  type DeviceRef,
  type ExcelMonthConfig,
} from '@/lib/excelConfig';
import { Icon } from './Icon';

interface ExcelConfigPanelProps {
  devices: Device[];
  readings: Reading[];
  clients: Client[];
  deviceDependencies: DeviceDependency[];
  deviceClients: DeviceClientWithClient[];
  suppliers: Supplier[];
  supplierInvoices: SupplierInvoice[];
  onDone: () => Promise<void>;
  onBack: () => void;
}

const NEW_PREFIX = 'new:';

function fmtPct(p: number) {
  return `${Number(p).toLocaleString('bg-BG', { maximumFractionDigits: 2 })}%`;
}
function fmtNum(v: number) {
  return v.toLocaleString('bg-BG', { maximumFractionDigits: 3 });
}
function quantityLabel(m: { value?: number; meterReadings?: Record<string, number> }) {
  if (m.meterReadings) return Object.values(m.meterReadings).map(fmtNum).join(' → ');
  return fmtNum(m.value ?? 0);
}


/** Ценова група за уред в София според Excel (абонат за ток / вид вода). */
function excelGroupFor(d: { name: string; type: string; company_id: string | null }): string | null {
  if (d.company_id !== EXCEL_CONFIG_COMPANY_ID) return null;
  if (d.type === 'electricity') {
    const m = d.name.match(/^Сграда (\d+)/);
    return m ? ELECTRICITY_GROUP_BY_BUILDING[m[1]] ?? null : null;
  }
  if (d.type === 'water') return /промишлен/i.test(d.name) ? WATER_GROUP_INDUSTRIAL : WATER_GROUP_POTABLE;
  return null;
}

export function ExcelConfigPanel(props: ExcelConfigPanelProps) {
  const [monthIdx, setMonthIdx] = useState(0);
  const cfg = EXCEL_MONTH_CONFIGS[monthIdx];
  return (
    <div>
      <div className="mx-auto mb-4 flex max-w-6xl flex-wrap gap-2">
        {EXCEL_MONTH_CONFIGS.map((c, i) => (
          <button
            key={c.month}
            onClick={() => setMonthIdx(i)}
            className={`rounded-lg border px-3.5 py-2 text-sm font-semibold shadow-sm ${i === monthIdx ? 'border-sky-500 bg-sky-50 text-sky-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <ExcelMonthPanel key={cfg.month} {...props} config={cfg} />
    </div>
  );
}

function ExcelMonthPanel({ devices, readings, clients, deviceDependencies, deviceClients, suppliers, supplierInvoices, onDone, onBack, config }: ExcelConfigPanelProps & { config: ExcelMonthConfig }) {
  const MONTH = config.month;
  const SERVICE_MONTH = MONTH.slice(0, 7);
  const monthShort = `${MONTH.slice(5, 7)}.${MONTH.slice(0, 4)}`;
  const [status, setStatus] = useState<'idle' | 'saving' | 'done'>('idle');
  const [log, setLog] = useState<string[]>([]);
  // null = проверява се; true/false = има ли новите полета в базата
  const [hasNewColumns, setHasNewColumns] = useState<boolean | null>(null);
  const [hasPriceGroups, setHasPriceGroups] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const a = await supabase.from('readings').select('adjustment').limit(1);
      const b = await supabase.from('devices').select('is_manual').limit(1);
      const c = await supabase.from('devices').select('price_group').limit(1);
      const d = await supabase.from('supplier_invoices').select('price_group').limit(1);
      if (!cancelled) {
        setHasNewColumns(!a.error && !b.error);
        setHasPriceGroups(!c.error && !d.error);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const companyDevices = useMemo(() => devices.filter((d) => d.company_id === EXCEL_CONFIG_COMPANY_ID), [devices]);
  const deviceName = (id: string) => devices.find((d) => d.id === id)?.name ?? id;
  const manualEnabled = hasNewColumns === true;

  // Ръчни уреди: съществуват ли вече
  const manualPlan = useMemo(() => config.manual.map((m) => {
    const existing = companyDevices.filter((d) => d.name === m.name);
    const like = companyDevices.filter((d) => d.name === m.likeDevice.name);
    return { cfg: m, existingId: existing.length === 1 ? existing[0].id : null, duplicate: existing.length > 1, like: like.length === 1 ? like[0] : null };
  }), [companyDevices]);
  const manualNames = new Set(config.manual.map((m) => m.name));

  const resolveDevice = (ref: DeviceRef): { id: string | null; error: string | null; skip?: boolean } => {
    const found = companyDevices.filter((d) => d.name === ref.name && (ref.number === undefined || d.number === ref.number));
    if (found.length === 1) return { id: found[0].id, error: null };
    if (found.length === 0 && manualNames.has(ref.name)) {
      // ръчен уред, който ще бъде създаден
      return manualEnabled ? { id: NEW_PREFIX + ref.name, error: null } : { id: null, error: null, skip: true };
    }
    return { id: null, error: `Уред „${ref.name}“${ref.number ? ` (номер ${ref.number})` : ''}: намерени ${found.length}, очаква се 1` };
  };

  const resolveClient = (name: string): { id: string | null; error: string | null } => {
    let found = clients.filter((c) => c.name === name);
    if (found.length > 1) found = found.filter((c) => c.company_id === EXCEL_CONFIG_COMPANY_ID);
    if (found.length === 1) return { id: found[0].id, error: null };
    return { id: null, error: `Клиент „${name}“: намерени ${found.length}, очаква се 1` };
  };

  const items = useMemo(() => config.items.map((cfg) => {
    const errors: string[] = [];
    const dev = resolveDevice(cfg.device);
    if (dev.error) errors.push(dev.error);
    let subtractIds: string[] | null = null;
    const skipped: string[] = [];
    if (cfg.subtracts) {
      subtractIds = [];
      for (const s of cfg.subtracts) {
        const r = resolveDevice(s);
        if (r.error) errors.push(r.error);
        else if (r.skip) skipped.push(s.name);
        else subtractIds.push(r.id!);
      }
    }
    let clientRows: { clientId: string; percentage: number }[] | null = null;
    if (cfg.clients) {
      clientRows = [];
      for (const c of cfg.clients) {
        const r = resolveClient(c.name);
        if (r.error) errors.push(r.error);
        else clientRows.push({ clientId: r.id!, percentage: c.percentage });
      }
    }
    const realId = dev.id && !dev.id.startsWith(NEW_PREFIX) ? dev.id : null;
    const curDeps = realId
      ? deviceDependencies.filter((d) => d.device_id === realId).sort((a, b) => a.sort_order - b.sort_order).map((d) => deviceName(d.depends_on_device_id))
      : [];
    const curClients = realId
      ? deviceClients.filter((dc) => dc.device_id === realId).map((dc) => `${dc.client?.name ?? '?'} ${fmtPct(dc.percentage)}`)
      : [];
    return {
      label: cfg.device.name + (cfg.device.number ? ` (№ ${cfg.device.number})` : ''),
      deviceId: dev.id,
      subtractIds,
      clientRows,
      currentSubtracts: curDeps.join('; ') || '—',
      newSubtracts: cfg.subtracts
        ? (cfg.subtracts.filter((s) => !skipped.includes(s.name)).map((s) => s.name).join('; ') || 'без изваждане')
        : null,
      currentClients: curClients.join('; ') || '—',
      newClients: cfg.clients ? (cfg.clients.map((c) => `${c.name} ${fmtPct(c.percentage)}`).join('; ') || 'без клиенти') : null,
      errors,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [companyDevices, clients, deviceDependencies, deviceClients, manualEnabled]);

  const adjustmentPlan = useMemo(() => config.adjustments.map((a) => {
    const dev = resolveDevice(a.device);
    const reading = dev.id ? readings.find((r) => r.device_id === dev.id && r.reading_date === MONTH) : undefined;
    return { cfg: a, deviceId: dev.id, error: dev.error, reading, current: Number(reading?.adjustment ?? 0) || 0 };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [companyDevices, readings]);

  // Показания за месеца (напр. сменени главни водомери)
  const readingPlan = useMemo(() => config.readings.map((rc) => {
    const dev = resolveDevice(rc.device);
    const reading = dev.id ? readings.find((r) => r.device_id === dev.id && r.reading_date === MONTH) : undefined;
    return {
      cfg: rc,
      deviceId: dev.id && !dev.id.startsWith(NEW_PREFIX) ? dev.id : null,
      error: dev.error,
      currentValue: reading ? (reading.raw_value ?? reading.value) : null,
      currentAdj: Number(reading?.adjustment ?? 0) || 0,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [companyDevices, readings]);

  // Ценови групи: локацията на уредите в София и доставчиците там
  const sofiaLocationId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of companyDevices) if (d.location_id) counts.set(d.location_id, (counts.get(d.location_id) ?? 0) + 1);
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }, [companyDevices]);
  const groupsEnabled = hasPriceGroups === true;
  const invoicePlan = useMemo(() => config.invoices.map((inv) => {
    const sup = suppliers
      .filter((s) => s.company_id === EXCEL_CONFIG_COMPANY_ID && s.location_id === sofiaLocationId && s.service_type === inv.service)
      .sort((a, b) => a.name.localeCompare(b.name))[0] ?? null;
    const supIds = new Set(suppliers.filter((s) => s.company_id === EXCEL_CONFIG_COMPANY_ID && s.location_id === sofiaLocationId && s.service_type === inv.service).map((s) => s.id));
    const existing = supplierInvoices.find((x) => supIds.has(x.supplier_id) && x.service_month === SERVICE_MONTH && (x.price_group ?? '') === inv.group) ?? null;
    const devicesInGroup = companyDevices.filter((d) => excelGroupFor(d) === inv.group).length;
    return { cfg: inv, supplier: sup, existing, devicesInGroup };
  }), [suppliers, supplierInvoices, companyDevices, sofiaLocationId]);
  const oldInvoices = useMemo(() => {
    const supIds = new Set(suppliers.filter((s) => s.company_id === EXCEL_CONFIG_COMPANY_ID && s.location_id === sofiaLocationId && (s.service_type === 'electricity' || s.service_type === 'water')).map((s) => s.id));
    return supplierInvoices.filter((x) => supIds.has(x.supplier_id) && x.service_month === SERVICE_MONTH && !x.price_group);
  }, [suppliers, supplierInvoices, sofiaLocationId]);
  const groupChanges = useMemo(() => companyDevices
    .map((d) => ({ d, group: excelGroupFor(d) }))
    .filter((x) => x.group !== null && (x.d.price_group ?? null) !== x.group), [companyDevices]);
  const groupErrors = groupsEnabled
    ? invoicePlan.filter((p) => !p.supplier).map((p) => `Няма доставчик за ${p.cfg.service === 'electricity' ? 'ток' : 'вода'} в локацията на София – фактурата „${p.cfg.group}“ не може да се създаде`)
    : [];

  const manualErrors = manualEnabled
    ? manualPlan.flatMap((m) => [
        ...(m.duplicate ? [`Ръчен уред „${m.cfg.name}“ съществува повече от веднъж`] : []),
        ...(!m.existingId && !m.like ? [`Уред „${m.cfg.likeDevice.name}“ (образец за „${m.cfg.name}“) не е намерен`] : []),
        ...m.cfg.clients.map((c) => resolveClient(c.name).error).filter((e): e is string => !!e),
      ])
    : [];
  const adjustmentErrors = manualEnabled
    ? adjustmentPlan.flatMap((a) => [
        ...(a.error ? [a.error] : []),
        ...(!a.error && !a.reading ? [`Няма показание за ${monthShort} на „${a.cfg.device.name}“ – корекцията ще се запише, след като се въведе показание`] : []),
      ])
    : [];
  const readingErrors = readingPlan.flatMap((r) => (r.error ? [r.error] : []));
  const allErrors = [...items.flatMap((i) => i.errors), ...manualErrors, ...groupErrors, ...readingErrors];

  const handleApply = async () => {
    if (allErrors.length > 0 || hasNewColumns === null || hasPriceGroups === null) return;
    setStatus('saving');
    const messages: string[] = [];
    const createdIds = new Map<string, string>(); // име → id

    // 1) Ръчни уреди и тяхното количество за месеца
    if (manualEnabled) {
      for (const m of manualPlan) {
        let id = m.existingId;
        if (!id) {
          const like = m.like!;
          const ins = await supabase.from('devices').insert({
            name: m.cfg.name,
            type: like.type,
            unit: like.unit,
            number: null,
            inventory_number: null,
            coefficient: 1,
            is_base: false,
            is_manual: !m.cfg.meterReadings,
            location: null,
            location_id: like.location_id,
            company_id: like.company_id,
            color: like.color,
            sort_order: like.sort_order,
          }).select('id').single();
          if (ins.error || !ins.data) { messages.push(`✗ ${m.cfg.name} – създаване: ${ins.error?.message}`); continue; }
          id = ins.data.id as string;
        } else if (!m.cfg.meterReadings) {
          await supabase.from('devices').update({ is_manual: true }).eq('id', id);
        }
        createdIds.set(m.cfg.name, id);
        const readingRows = m.cfg.meterReadings
          ? Object.entries(m.cfg.meterReadings).map(([date, v]) => ({ device_id: id, reading_date: date, value: v, raw_value: v, note: m.cfg.note }))
          : [{ device_id: id, reading_date: MONTH, value: m.cfg.value ?? 0, raw_value: m.cfg.value ?? 0, note: m.cfg.note }];
        const rd = await supabase.from('readings').upsert(readingRows, { onConflict: 'device_id,reading_date' });
        if (rd.error) { messages.push(`✗ ${m.cfg.name} – показания: ${rd.error.message}`); continue; }
        const delC = await supabase.from('device_clients').delete().eq('device_id', id);
        if (delC.error) { messages.push(`✗ ${m.cfg.name} – клиенти: ${delC.error.message}`); continue; }
        const insC = await supabase.from('device_clients').insert(
          m.cfg.clients.map((c) => ({ device_id: id, client_id: resolveClient(c.name).id, percentage: c.percentage })),
        );
        if (insC.error) { messages.push(`✗ ${m.cfg.name} – клиенти: ${insC.error.message}`); continue; }
        messages.push(`✓ ${m.cfg.name}: ${quantityLabel(m.cfg)}`);
      }
    }
    const realId = (id: string) => (id.startsWith(NEW_PREFIX) ? createdIds.get(id.slice(NEW_PREFIX.length)) ?? null : id);

    // 2) Зависимости и клиенти
    for (const it of items) {
      const id = it.deviceId ? realId(it.deviceId) : null;
      if (!id) { messages.push(`✗ ${it.label} – уредът не е намерен`); continue; }
      if (it.subtractIds) {
        const subs = it.subtractIds.map(realId).filter((s): s is string => !!s);
        const del = await supabase.from('device_dependencies').delete().eq('device_id', id);
        if (del.error) { messages.push(`✗ ${it.label} – зависимости: ${del.error.message}`); continue; }
        if (subs.length > 0) {
          const ins = await supabase.from('device_dependencies').insert(subs.map((sub, i) => ({ device_id: id, depends_on_device_id: sub, sort_order: i })));
          if (ins.error) { messages.push(`✗ ${it.label} – зависимости: ${ins.error.message}`); continue; }
        }
      }
      if (it.clientRows) {
        const del = await supabase.from('device_clients').delete().eq('device_id', id);
        if (del.error) { messages.push(`✗ ${it.label} – клиенти: ${del.error.message}`); continue; }
        if (it.clientRows.length > 0) {
          const ins = await supabase.from('device_clients').insert(it.clientRows.map((c) => ({ device_id: id, client_id: c.clientId, percentage: c.percentage })));
          if (ins.error) { messages.push(`✗ ${it.label} – клиенти: ${ins.error.message}`); continue; }
        }
      }
      messages.push(`✓ ${it.label}`);
    }

    // 2б) Показания за месеца (с корекция, ако е зададена)
    for (const r of readingPlan) {
      if (!r.deviceId) continue;
      const adjPart = manualEnabled && r.cfg.adjustment !== undefined ? { adjustment: r.cfg.adjustment } : {};
      const up = await supabase.from('readings').upsert(
        { device_id: r.deviceId, reading_date: MONTH, value: r.cfg.value, raw_value: r.cfg.value, note: r.cfg.note, ...adjPart },
        { onConflict: 'device_id,reading_date' },
      );
      messages.push(up.error
        ? `✗ ${r.cfg.device.name} – показание: ${up.error.message}`
        : `✓ ${r.cfg.device.name}: ${fmtNum(r.cfg.value)}${r.cfg.adjustment ? `, корекция ${r.cfg.adjustment > 0 ? '+' : ''}${fmtNum(r.cfg.adjustment)}` : ''}`);
      if (!manualEnabled && r.cfg.adjustment) messages.push(`– ${r.cfg.device.name}: корекцията е пропусната (няма поле „корекция“ в базата)`);
    }

    // 3) Корекции за месеца
    if (manualEnabled) {
      for (const a of adjustmentPlan) {
        if (!a.deviceId || !a.reading) { messages.push(`– ${a.cfg.device.name}: корекцията е пропусната (няма показание за ${monthShort})`); continue; }
        const up = await supabase.from('readings').update({ adjustment: a.cfg.value }).eq('id', a.reading.id);
        if (up.error) messages.push(`✗ ${a.cfg.device.name} – корекция: ${up.error.message}`);
        else messages.push(`✓ ${a.cfg.device.name}: корекция ${a.cfg.value > 0 ? '+' : ''}${fmtNum(a.cfg.value)}`);
      }
    }

    // 4) Ценови групи на уредите и фактури по група за месеца
    if (groupsEnabled) {
      const byGroup = new Map<string, string[]>();
      for (const d of companyDevices) {
        const g = excelGroupFor(d);
        if (g) byGroup.set(g, [...(byGroup.get(g) ?? []), d.id]);
      }
      // и новосъздадените уреди
      for (const [name, id] of createdIds) {
        const like = manualPlan.find((m) => m.cfg.name === name)?.like;
        const g = like ? excelGroupFor({ name, type: like.type, company_id: like.company_id }) : null;
        if (g) byGroup.set(g, [...(byGroup.get(g) ?? []), id]);
      }
      for (const [g, ids] of byGroup) {
        const up = await supabase.from('devices').update({ price_group: g }).in('id', ids);
        messages.push(up.error ? `✗ Група „${g}“: ${up.error.message}` : `✓ Група „${g}“: ${ids.length} уреда`);
      }
      for (const p of invoicePlan) {
        if (p.existing || !p.supplier) continue;
        const vat = Math.round(p.cfg.amount * 0.2 * 100) / 100;
        const ins = await supabase.from('supplier_invoices').insert({
          supplier_id: p.supplier.id,
          invoice_number: `Excel ${monthShort} – ${p.cfg.group}`,
          invoice_date: `${SERVICE_MONTH}-28`,
          service_month: SERVICE_MONTH,
          quantity: p.cfg.quantity,
          unit: p.cfg.unit,
          amount: p.cfg.amount,
          vat_amount: vat,
          total_amount: Math.round((p.cfg.amount + vat) * 100) / 100,
          note: `Създадено от „Настройки от Excel“ (${config.source}). ${p.cfg.source}`,
          price_group: p.cfg.group,
        });
        messages.push(ins.error ? `✗ Фактура „${p.cfg.group}“: ${ins.error.message}` : `✓ Фактура „${p.cfg.group}“: ${fmtNum(p.cfg.quantity)} ${p.cfg.unit}, ${fmtNum(p.cfg.amount)} €`);
      }
    }

    setLog(messages);
    await onDone();
    setStatus('done');
  };

  const failed = log.filter((l) => l.startsWith('✗'));
  const skippedMsgs = log.filter((l) => l.startsWith('–'));

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Настройки от Excel – {config.label}</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-500">
            Зависимостите („изважда“), процентите на клиентите, ръчните количества и корекциите за уредите в София, така че сметката да съвпада с месечния Excel.
            Останалите уреди не се променят. Може да се пусне повторно – резултатът е същият.
          </p>
        </div>
        <button
          onClick={onBack}
          className="inline-flex items-center gap-2 self-start rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-600 shadow-sm hover:bg-slate-50"
        >
          <Icon name="ArrowLeft" size={16} />
          Обратно
        </button>
      </div>

      {hasNewColumns === false && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-semibold">Ръчните количества и корекциите ще бъдат пропуснати: в базата още няма новите полета.</p>
          <p className="mt-1">
            В чата на Bolt напишете: <span className="select-all rounded bg-white px-1.5 py-0.5 font-mono text-xs">Apply the migration supabase/migrations/20261022090000_add_manual_devices_and_adjustments.sql</span>
            {' '}и след това отворете този екран отново. Зависимостите и процентите може да се запишат и сега.
          </p>
        </div>
      )}

      {allErrors.length > 0 && (
        <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <p className="font-semibold">Не може да се приложи: някои имена не съвпадат с уредите или клиентите в приложението.</p>
          <ul className="mt-1 list-disc pl-5">{allErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </div>
      )}

      {status === 'done' && (
        <div className={`mb-4 rounded-xl border px-4 py-3 text-sm ${failed.length ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
          <p className="font-semibold">{failed.length ? `Готово с ${failed.length} грешки.` : 'Готово. Всички настройки са записани.'}</p>
          {(failed.length > 0 || skippedMsgs.length > 0) && <ul className="mt-1 list-disc pl-5">{[...failed, ...skippedMsgs].map((l, i) => <li key={i}>{l}</li>)}</ul>}
          <p className="mt-1">Отворете Справката за {config.label.toLowerCase()}, за да видите новите суми.</p>
        </div>
      )}

      {manualEnabled && (
        <section className="mb-6">
          <h3 className="mb-2 text-sm font-semibold text-slate-700">Ръчни уреди и нови уреди – количества за {monthShort}</h3>
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/50 text-left text-xs font-medium text-slate-500">
                  <th className="px-4 py-3">Уред</th>
                  <th className="px-4 py-3">Състояние</th>
                  <th className="px-4 py-3 text-right">Количество / показания</th>
                  <th className="px-4 py-3">Клиент</th>
                  <th className="px-4 py-3">Откъде</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50 align-top">
                {manualPlan.map((m) => (
                  <tr key={m.cfg.name}>
                    <td className="px-4 py-3 font-medium text-slate-700">{m.cfg.name}</td>
                    <td className="px-4 py-3 text-slate-500">{m.existingId ? 'съществува' : 'ще бъде създаден'}{m.cfg.meterReadings ? ' · с брояч' : ' · ръчен'}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{quantityLabel(m.cfg)} {m.like?.unit ?? ''}</td>
                    <td className="px-4 py-3 text-slate-800">{m.cfg.clients.map((c) => `${c.name} ${fmtPct(c.percentage)}`).join('; ')}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{m.cfg.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {manualEnabled && (
        <section className="mb-6">
          <h3 className="mb-2 text-sm font-semibold text-slate-700">Корекции за {monthShort}</h3>
          {adjustmentErrors.length > 0 && (
            <ul className="mb-2 list-disc pl-5 text-xs text-amber-700">{adjustmentErrors.map((e, i) => <li key={i}>{e}</li>)}</ul>
          )}
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/50 text-left text-xs font-medium text-slate-500">
                  <th className="px-4 py-3">Уред</th>
                  <th className="px-4 py-3 text-right">Сега</th>
                  <th className="px-4 py-3 text-right">След</th>
                  <th className="px-4 py-3">Откъде</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {adjustmentPlan.map((a) => (
                  <tr key={a.cfg.device.name}>
                    <td className="px-4 py-3 font-medium text-slate-700">{a.cfg.device.name}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">{fmtNum(a.current)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{a.cfg.value > 0 ? '+' : ''}{fmtNum(a.cfg.value)}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{a.cfg.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {hasPriceGroups === false && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-semibold">Отделните цени по абонат и за промишлената вода ще бъдат пропуснати: в базата още няма полето „ценова група“.</p>
          <p className="mt-1">
            В чата на Bolt напишете: <span className="select-all rounded bg-white px-1.5 py-0.5 font-mono text-xs">Apply the migration supabase/migrations/20261022110000_add_price_groups.sql</span>
            {' '}и след това отворете този екран отново.
          </p>
        </div>
      )}

      {groupsEnabled && config.invoices.length > 0 && (
        <section className="mb-6">
          <h3 className="mb-2 text-sm font-semibold text-slate-700">Отделни цени: абонати за ток, питейна и промишлена вода</h3>
          <p className="mb-2 text-xs text-slate-500">
            {groupChanges.length > 0 ? `${groupChanges.length} уреда ще получат ценова група.` : 'Всички уреди вече имат ценова група.'}
            {' '}Всяка група се оценява по своята фактура, както в Excel.
          </p>
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/50 text-left text-xs font-medium text-slate-500">
                  <th className="px-4 py-3">Група</th>
                  <th className="px-4 py-3 text-right">Уреди</th>
                  <th className="px-4 py-3 text-right">Фактура {monthShort}</th>
                  <th className="px-4 py-3">Доставчик</th>
                  <th className="px-4 py-3">Състояние</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50 align-top">
                {invoicePlan.map((p) => (
                  <tr key={p.cfg.group}>
                    <td className="px-4 py-3 font-medium text-slate-700">{p.cfg.group}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{p.devicesInGroup}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">{fmtNum(p.cfg.quantity)} {p.cfg.unit} · {fmtNum(p.cfg.amount)} €</td>
                    <td className="px-4 py-3 text-slate-600">{p.supplier?.name ?? <span className="text-red-600">няма</span>}</td>
                    <td className="px-4 py-3 text-slate-500">{p.existing ? `има фактура (${p.existing.invoice_number})` : 'ще бъде създадена'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {oldInvoices.length > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              Фактури за {monthShort} без група ({oldInvoices.map((x) => x.invoice_number).join(', ')}) няма да се ползват за уредите с група.
              Ако вече са заменени от фактурите по група, може да ги изтриете от „Доставчици“.
            </p>
          )}
        </section>
      )}

      {readingPlan.length > 0 && (
        <section className="mb-6">
          <h3 className="mb-2 text-sm font-semibold text-slate-700">Показания за {monthShort}</h3>
          <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/50 text-left text-xs font-medium text-slate-500">
                  <th className="px-4 py-3">Уред</th>
                  <th className="px-4 py-3 text-right">Сега</th>
                  <th className="px-4 py-3 text-right">След</th>
                  <th className="px-4 py-3">Откъде</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50">
                {readingPlan.map((r) => (
                  <tr key={r.cfg.device.name}>
                    <td className="px-4 py-3 font-medium text-slate-700">{r.cfg.device.name}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
                      {r.currentValue === null ? '—' : fmtNum(Number(r.currentValue))}{r.currentAdj ? ` (${r.currentAdj > 0 ? '+' : ''}${fmtNum(r.currentAdj)})` : ''}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {fmtNum(r.cfg.value)}{r.cfg.adjustment ? ` (${r.cfg.adjustment > 0 ? '+' : ''}${fmtNum(r.cfg.adjustment)})` : ''}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500">{r.cfg.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <h3 className="mb-2 text-sm font-semibold text-slate-700">Зависимости и клиенти</h3>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-100 bg-slate-50/50 text-left text-xs font-medium text-slate-500">
              <th className="px-4 py-3">Уред</th>
              <th className="px-4 py-3">Изважда – сега</th>
              <th className="px-4 py-3">Изважда – след</th>
              <th className="px-4 py-3">Клиенти – сега</th>
              <th className="px-4 py-3">Клиенти – след</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-50 align-top">
            {items.map((it, i) => (
              <tr key={i} className={it.errors.length ? 'bg-red-50/40' : ''}>
                <td className="px-4 py-3 font-medium text-slate-700">{it.label}</td>
                <td className="px-4 py-3 text-slate-500">{it.newSubtracts === null ? <span className="text-slate-300">без промяна</span> : it.currentSubtracts}</td>
                <td className="px-4 py-3 text-slate-800">{it.newSubtracts ?? <span className="text-slate-300">—</span>}</td>
                <td className="px-4 py-3 text-slate-500">{it.newClients === null ? <span className="text-slate-300">без промяна</span> : it.currentClients}</td>
                <td className="px-4 py-3 text-slate-800">{it.newClients ?? <span className="text-slate-300">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {config.warning && (
        <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{config.warning}</p>
      )}

      <div className="mt-4 flex items-center justify-end gap-3">
        <button
          onClick={handleApply}
          disabled={allErrors.length > 0 || status === 'saving' || hasNewColumns === null || hasPriceGroups === null}
          className="inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Icon name="Save" size={16} />
          {status === 'saving' ? 'Записване…' : hasNewColumns === null || hasPriceGroups === null ? 'Проверка…' : 'Приложи настройките'}
        </button>
      </div>
    </div>
  );
}

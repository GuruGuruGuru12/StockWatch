// Pestaña Pedidos del panel, hecha con Astryx. Solo dibuja: los datos, reglas y textos vienen listos de admin.js.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AlertDialog } from "@astryxdesign/core/AlertDialog";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { DropdownMenu, DropdownMenuDivider, DropdownMenuItem } from "@astryxdesign/core/DropdownMenu";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { InternationalizationProvider } from "@astryxdesign/core/i18n";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { Theme } from "@astryxdesign/core/theme";
import { VStack } from "@astryxdesign/core/VStack";
import { highMarketTheme as temaHighMarket } from "./high-market.js";

const TEXTOS = { es: {
  "@astryx.button.loading": "Cargando",
  "@astryx.dropdownMenu.label": "Menú",
  "@astryx.inputClearButton.tooltip": "Borrar",
  "@astryx.textInput.clearLabel": "Borrar {label}",
} };
const COLOR = { pagado: "success", enviado: "success", entregado: "success", cancelado: "error" };
const crece = { flex: "1 1 0", minWidth: 0, overflowWrap: "anywhere" };

const Fila = ({ children, monto }) => (
  <HStack gap={3} hAlign="between" vAlign="start">
    <div style={crece}>{children}</div>
    <Text hasTabularNumbers textWrap="nowrap">{monto}</Text>
  </HStack>
);

const Cartas = ({ cartas }) => (
  <VStack gap={1.5} as="ul">
    {cartas.map((c, i) => <li key={i}><Fila monto={c.monto}>{c.cantidad} × {c.nombre} <Text type="supporting">{c.detalle}</Text></Fila></li>)}
  </VStack>
);

// Pedido de Scry: solo se mira; el estado, el chat y la entrega se manejan en Scry.
function PedidoScry({ p }) {
  return (
    <Card>
      <VStack gap={3}>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Heading level={3}>{p.id}</Heading>
          <Badge label="Scry" variant="info" />
          <Badge label={p.estado} variant={p.porAtender ? undefined : "success"} />
          <Text type="supporting">{p.fecha}</Text>
          <div style={{ marginInlineStart: "auto" }}><Text size="lg" weight="bold" color="accent" hasTabularNumbers>{p.total}</Text></div>
        </HStack>
        {p.sinLeer && <Banner status="warning" title={p.sinLeer} description="Respóndele en el chat del pedido, en Scry." />}
        {p.envio && <MetadataList label={{ position: "start", width: 88 }}><MetadataListItem label="Envío">{p.envio}</MetadataListItem></MetadataList>}
        <Divider />
        {p.faltanCartas ? <Text type="supporting">Sus cartas llegan en la próxima sincronización.</Text> : <Cartas cartas={p.cartas} />}
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Button label="Abrir Scry" aria-label={`Abrir Scry para ver el pedido ${p.id}`} href="https://marketplace.scry.cl/" target="_blank" rel="noopener" />
        </HStack>
      </VStack>
    </Card>
  );
}

function Pedido({ p, hacer }) {
  const [cambios, setCambios] = useState(null);
  const [cancelando, setCancelando] = useState(false);
  useEffect(() => setCambios(null), [p]);
  return (
    <Card>
      <VStack gap={3}>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Heading level={3}>#{p.id}</Heading>
          <Badge label={p.estado} variant={COLOR[p.estadoId]} />
          <Text type="supporting">{p.fecha}</Text>
          <div style={{ marginInlineStart: "auto" }}><Text size="lg" weight="bold" color="accent" hasTabularNumbers>{p.total}</Text></div>
        </HStack>
        {p.revisar && <Banner status="error" title="Revisa antes de cobrar" description={p.revisar} />}
        {p.plazoUrgente && <Banner status="error" title={p.plazo} />}
        <div style={crece}>
          <Text weight="semibold">{p.nombre || "Sin nombre"}</Text>
          {p.sinCuenta && <Text type="supporting"> · sin cuenta</Text>}
          <Text display="block" color="secondary">{p.contacto}</Text>
        </div>
        <MetadataList label={{ position: "start", width: 88 }}>
          <MetadataListItem label="Entrega">{p.entrega}</MetadataListItem>
          {p.pago && <MetadataListItem label="Pago">{p.pago}{p.conIva && <Text weight="semibold" color="accent"> · cobrar {p.conIva} con IVA</Text>}</MetadataListItem>}
          {p.descuentos && <MetadataListItem label="Descuento">{p.descuentos}</MetadataListItem>}
          {p.nota && <MetadataListItem label="Nota">{p.nota}</MetadataListItem>}
        </MetadataList>
        <Divider />
        <Cartas cartas={p.cartas} />
        {p.plazo && !p.plazoUrgente && <Text type="supporting">{p.plazo}</Text>}
        <HStack gap={2} vAlign="center" wrap="wrap">
          {p.siguiente && <Button variant="primary" label={`Marcar ${p.siguiente}`} clickAction={() => hacer.estado(p, p.siguiente)} />}
          {p.whatsapp && <Button label="WhatsApp" href={p.whatsapp} target="_blank" rel="noopener" />}
          <Button label="Editar" onClick={() => hacer.editar(p)} />
          <DropdownMenu button={{ label: "Más", variant: "ghost" }} presentation="adaptive">
            {p.correo && <DropdownMenuItem label="Escribir correo" href={p.correo} />}
            <DropdownMenuItem label={cambios ? "Ocultar cambios" : "Ver cambios"} onClick={async () => setCambios(cambios ? null : await hacer.cambios(p))} />
            <DropdownMenuDivider />
            {p.otros.map((o) => <DropdownMenuItem key={o.id} label={`Pasar a ${o.nombre}`} onClick={() => hacer.estado(p, o.id)} />)}
            {p.estadoId !== "cancelado" && <DropdownMenuItem label="Cancelar pedido" variant="destructive" onClick={() => setCancelando(true)} />}
          </DropdownMenu>
        </HStack>
        {cambios && <VStack gap={1.5} as="ul" aria-label={`Cambios del pedido #${p.id}`}>
          {cambios.length ? cambios.map((c, i) => <li key={i}><Text type="supporting">{c.fecha}</Text> <Text weight="semibold">{c.motivo}</Text> {c.detalle}</li>)
            : <li><Text type="supporting">Sin cambios registrados.</Text></li>}
        </VStack>}
      </VStack>
      <AlertDialog isOpen={cancelando} onOpenChange={setCancelando} title={`¿Cancelar el pedido #${p.id}?`}
        description="Sus cartas vuelven a la tienda. No se avisa al cliente." cancelLabel="Volver" actionLabel="Cancelar pedido"
        onAction={() => { setCancelando(false); hacer.estado(p, "cancelado"); }} />
    </Card>
  );
}

function PorBajar({ cartas, mensaje, hacer }) {
  return (
    <Card>
      <VStack gap={3}>
        <Heading level={2}>Pendientes de bajar en Scry</Heading>
        <Text color="secondary">Ya vendidas: bájalas en Scry y marca "Listo". Mientras, la tienda las sigue apartando.</Text>
        <VStack gap={2} as="ul">
          {cartas.map((c) => <li key={c.id}>
            <HStack gap={3} hAlign="between" vAlign="center">
              <div style={crece}><Text weight="semibold">{c.nombre}</Text> <Text type="supporting">{c.detalle}</Text></div>
              <Button size="sm" label="Listo" aria-label={`Listo, ${c.nombre} bajada en Scry`} clickAction={() => hacer.bajada(c.id)} />
            </HStack>
          </li>)}
        </VStack>
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Button size="sm" label="Descargar CSV para Scry (ManaBox)" onClick={hacer.exportarScry} />
          <span role="status"><Text type="supporting">{mensaje}</Text></span>
        </HStack>
      </VStack>
    </Card>
  );
}

function Pantalla({ filtro, filtros, busqueda, mensaje, vencen, pedidos, vacio, porBajar, mensajeScry, hacer }) {
  return (
    <VStack gap={4}>
      {porBajar.length > 0 && <PorBajar cartas={porBajar} mensaje={mensajeScry} hacer={hacer} />}
      {vencen && <Banner status="error" title={vencen} />}
      <HStack gap={2} wrap="wrap">
        <Button variant="primary" label="+ Venta presencial" onClick={hacer.venta} />
        <Button label="+ Nuevo pedido" onClick={hacer.nuevo} />
      </HStack>
      <HStack gap={2} wrap="wrap">
        <div style={{ flex: "2 1 220px" }}><TextInput type="search" label="Buscar pedidos" isLabelHidden width="100%" startIcon="search" hasClear autoComplete="off"
          placeholder="N.º, nombre, correo o carta…" value={busqueda} onChange={hacer.buscar} /></div>
        <div style={{ flex: "1 1 180px" }}><Selector label="Estado" isLabelHidden width="100%" presentation="adaptive" options={filtros} value={filtro} onChange={hacer.filtrar} /></div>
      </HStack>
      <HStack gap={2} hAlign="between" vAlign="center" wrap="wrap">
        <span role="status"><Text type="supporting">{mensaje}</Text></span>
        <Button size="sm" variant="ghost" label="Exportar estos pedidos a CSV (respaldo)" onClick={hacer.exportar} />
      </HStack>
      {pedidos.map((p) => p.scry ? <PedidoScry key={p.id} p={p} /> : <Pedido key={p.id} p={p} hacer={hacer} />)}
      {vacio && <EmptyState title={vacio} isCompact />}
      <Text type="supporting">Aquí aparecen los pedidos confirmados en la tienda, con o sin cuenta, y los que creas con "Nuevo pedido". Pendiente y Confirmado apartan las cartas hasta 7 días; Cancelado las devuelve. Al pasar a Pagado, Enviado o Entregado, sus cartas pasan a "Pendientes de bajar en Scry". Los pedidos pagados en Scry llegan solos después de cada sincronización y aquí solo se miran: Scry no entrega los datos del comprador ni deja cambiar el estado desde afuera.</Text>
    </VStack>
  );
}

const raiz = createRoot(document.getElementById("pedidos-ui"));
window.PedidosUI = { pintar: (datos) => raiz.render(
  <InternationalizationProvider locale="es" overrides={TEXTOS}>
    <Theme theme={temaHighMarket} mode="dark"><Pantalla {...datos} /></Theme>
  </InternationalizationProvider>) };

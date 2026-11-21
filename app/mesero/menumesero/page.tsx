"use client";

/**
 * app/mesero/menumesero/page.tsx
 *
 * Pantalla del mesero con el diseño de la vitrina:
 * - Categorías en una fila (orden de `categorias.orden`, editable y guardado
 *   en este dispositivo) + buscador y filtro "Ordenar".
 * - Productos con sabores/porciones abren el modal de chips (igual que la
 *   vitrina y la página de domicilios). Los demás se agregan con un toque.
 * - Nota por producto en la cesta (se puede aplicar solo a algunas unidades).
 * - Se conserva la lógica del mesero: mesa obligatoria, domicilio con
 *   dirección y valor, medio de pago, nombre del cliente (se busca o se crea),
 *   notas del pedido y propina sugerida solo para mesas.
 * - El pedido se guarda con la función crear_pedido_mesero en UNA sola
 *   transacción, para que el ticket salga completo (con sabores y porciones).
 */

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { toast, Toaster } from "sonner";
import {
  Check, Loader2, Minus, Plus, ShoppingBag, X, Search, Send,
  Pencil, ChevronLeft, ChevronRight, ArrowUpDown, StickyNote, Home,
} from "lucide-react";

interface Categoria {
  id: string;
  nombre: string;
  icono: string | null;
  orden: number;
}

interface Sabor {
  id: string;
  nombre: string;
}

interface Producto {
  id: string;
  nombre: string;
  precio: number;
  categoria_id: string;
  orden: number;
  max_sabores: number;
  porciones_min: number | null;
  porciones_max: number | null;
}

interface Mesa {
  id: string;
  numero: string;
  estado: string;
}

interface ItemCesta {
  key: string;
  producto: Producto;
  cantidad: number;
  sabores: Sabor[];
  porciones: number | null;
  nota: string;
}

const MEDIOS_PAGO = [
  { v: "efectivo", label: "Efectivo" },
  { v: "nequi", label: "Nequi" },
  { v: "daviplata", label: "Daviplata" },
  { v: "bold", label: "Bold" },
];

type OrdenProductos = "menu" | "precio_asc" | "precio_desc" | "nombre";

const OPCIONES_ORDEN: { v: OrdenProductos; label: string }[] = [
  { v: "menu", label: "Como el menú" },
  { v: "precio_asc", label: "Precio ↑" },
  { v: "precio_desc", label: "Precio ↓" },
  { v: "nombre", label: "Nombre A-Z" },
];

// Preferencias guardadas en ESTE dispositivo (no tocan la base de datos)
const leerPreferencia = <T,>(clave: string): T | null => {
  try {
    const v = localStorage.getItem(clave);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
};

const guardarPreferencia = (clave: string, valor: unknown) => {
  try {
    localStorage.setItem(clave, JSON.stringify(valor));
  } catch {
    // Sin almacenamiento disponible: el cambio dura hasta recargar
  }
};

const pesos = (n: number) => "$" + Number(n).toLocaleString("es-CO");

const opcionesPorciones = (min: number, max: number) => {
  const r: number[] = [];
  for (let n = min; n <= max; n += 2) r.push(n);
  return r;
};

// Mesas con número primero (1, 2, 3…), luego las de texto (Domicilio, Para Llevar)
const ordenarMesas = (lista: Mesa[]) =>
  [...lista].sort((a, b) => {
    const numeroA = a.numero.match(/\d+/);
    const numeroB = b.numero.match(/\d+/);
    if (numeroA && numeroB) return parseInt(numeroA[0]) - parseInt(numeroB[0]);
    if (numeroA) return 1;
    if (numeroB) return -1;
    return a.numero.localeCompare(b.numero);
  });

// En PC, la rueda del mouse (arriba/abajo) desliza de lado las filas de
// categorías y de "Ordenar". En celular y trackpad se siguen deslizando normal.
const ruedaHorizontal = (el: HTMLElement | null) => {
  if (!el || el.dataset.rueda) return;
  el.dataset.rueda = "1";
  el.addEventListener(
    "wheel",
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    },
    { passive: false }
  );
};

export default function MeseroPage() {
  // ---------- Datos ----------
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [negocioId, setNegocioId] = useState<string | null>(null);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [productos, setProductos] = useState<Producto[]>([]);
  const [saboresPorProducto, setSaboresPorProducto] = useState<Record<string, Sabor[]>>({});
  const [mesas, setMesas] = useState<Mesa[]>([]);

  // ---------- Navegación de productos ----------
  const [categoriaActiva, setCategoriaActiva] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState("");
  const [editandoCategorias, setEditandoCategorias] = useState(false);
  const [ordenProductos, setOrdenProductos] = useState<OrdenProductos>("menu");

  // ---------- Pedido (lógica del mesero) ----------
  const [cesta, setCesta] = useState<ItemCesta[]>([]);
  const [mesaSeleccionada, setMesaSeleccionada] = useState<string>("");
  const [medioPago, setMedioPago] = useState<string>("");
  const [nombreCliente, setNombreCliente] = useState<string>("");
  const [notasPedido, setNotasPedido] = useState<string>("");
  const [direccionDomicilio, setDireccionDomicilio] = useState("");
  const [valorDomicilio, setValorDomicilio] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [cestaAbierta, setCestaAbierta] = useState(false); // hoja de la cesta en celular

  // ---------- Nota sobre una línea de la cesta ----------
  const [notaItemKey, setNotaItemKey] = useState<string | null>(null);
  const [notaTexto, setNotaTexto] = useState("");
  const [notaCantidad, setNotaCantidad] = useState(1);

  // ---------- Modal sabores / porciones ----------
  const [prodModal, setProdModal] = useState<Producto | null>(null);
  const [saboresSel, setSaboresSel] = useState<string[]>([]);
  const [porcionesSel, setPorcionesSel] = useState<number | null>(null);
  const [cantidadModal, setCantidadModal] = useState(1);
  const [notaModal, setNotaModal] = useState("");
  const [errorModal, setErrorModal] = useState("");

  useEffect(() => {
    cargarDatos();
  }, []);

  const cargarDatos = async () => {
    try {
      setLoading(true);

      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        setError("Usuario no autenticado");
        return;
      }

      const { data: usuarioData, error: usuarioError } = await supabase
        .from("usuarios")
        .select("negocio_id")
        .eq("auth_user_id", user.id)
        .single();

      if (usuarioError || !usuarioData) {
        setError("Usuario no encontrado en el sistema");
        return;
      }

      const negId = usuarioData.negocio_id;
      setNegocioId(negId);

      const { data: categoriasData, error: errorCat } = await supabase
        .from("categorias")
        .select("id, nombre, icono, orden")
        .eq("activo", true)
        .eq("negocio_id", negId)
        .order("orden", { ascending: true });
      if (errorCat) throw errorCat;

      const { data: productosData, error: errorProd } = await supabase
        .from("productos")
        .select("id, nombre, precio, categoria_id, orden, max_sabores, porciones_min, porciones_max")
        .eq("activo", true)
        .eq("negocio_id", negId)
        .order("orden", { ascending: true });
      if (errorProd) throw errorProd;

      const { data: mesasData, error: errorMesas } = await supabase
        .from("mesas")
        .select("*")
        .eq("activo", true)
        .eq("negocio_id", negId);
      if (errorMesas) throw errorMesas;

      const lista = (productosData as Producto[]) ?? [];

      // Sabores de los productos que los tienen (misma consulta que la vitrina)
      const idsConSabores = lista.filter((p) => (p.max_sabores ?? 0) > 0).map((p) => p.id);
      const mapa: Record<string, Sabor[]> = {};
      if (idsConSabores.length > 0) {
        const { data: relaciones } = await supabase
          .from("producto_sabores")
          .select("producto_id, sabores ( id, nombre, activo, orden )")
          .in("producto_id", idsConSabores);

        ((relaciones as any[]) ?? []).forEach((r) => {
          if (!r.sabores || r.sabores.activo === false) return;
          if (!mapa[r.producto_id]) mapa[r.producto_id] = [];
          mapa[r.producto_id].push(r.sabores);
        });
        Object.values(mapa).forEach((arr) =>
          arr.sort((a: any, b: any) => (a.orden ?? 0) - (b.orden ?? 0) || a.nombre.localeCompare(b.nombre))
        );
      }

      // Solo categorías con productos, en el orden guardado en este dispositivo
      const conProductos = ((categoriasData as Categoria[]) ?? []).filter((c) =>
        lista.some((p) => p.categoria_id === c.id)
      );
      const ordenGuardado = leerPreferencia<string[]>(`mesero-orden-categorias-${negId}`) ?? [];
      const posicion = (id: string) => {
        const i = ordenGuardado.indexOf(id);
        return i === -1 ? Number.MAX_SAFE_INTEGER : i;
      };
      const categoriasOrdenadas = conProductos
        .map((c, i) => ({ c, i }))
        .sort((a, b) => posicion(a.c.id) - posicion(b.c.id) || a.i - b.i)
        .map((x) => x.c);

      const ordenProdGuardado = leerPreferencia<OrdenProductos>(`mesero-orden-productos-${negId}`);
      if (ordenProdGuardado && OPCIONES_ORDEN.some((o) => o.v === ordenProdGuardado)) {
        setOrdenProductos(ordenProdGuardado);
      }

      setProductos(lista);
      setSaboresPorProducto(mapa);
      setCategorias(categoriasOrdenadas);
      setCategoriaActiva(categoriasOrdenadas[0]?.id ?? null);
      setMesas(ordenarMesas((mesasData as Mesa[]) ?? []));
      setError(null);
    } catch (err) {
      console.error("Error cargando datos:", err);
      setError("Error al cargar los datos");
    } finally {
      setLoading(false);
    }
  };

  // ---------- Derivados ----------
  const nombreCategoria = (id: string) => categorias.find((c) => c.id === id)?.nombre ?? "";

  const productosVisibles = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    // Con búsqueda: se busca en todo el menú (nombre del producto o de la categoría)
    const lista = q
      ? productos.filter(
          (p) => p.nombre.toLowerCase().includes(q) || nombreCategoria(p.categoria_id).toLowerCase().includes(q)
        )
      : productos.filter((p) => p.categoria_id === categoriaActiva);

    switch (ordenProductos) {
      case "precio_asc":
        return [...lista].sort((a, b) => a.precio - b.precio || a.nombre.localeCompare(b.nombre));
      case "precio_desc":
        return [...lista].sort((a, b) => b.precio - a.precio || a.nombre.localeCompare(b.nombre));
      case "nombre":
        return [...lista].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
      default:
        return lista;
    }
  }, [productos, categoriaActiva, ordenProductos, busqueda, categorias]);

  const moverCategoria = (id: string, direccion: -1 | 1) => {
    setCategorias((prev) => {
      const i = prev.findIndex((c) => c.id === id);
      const j = i + direccion;
      if (i === -1 || j < 0 || j >= prev.length) return prev;
      const nueva = [...prev];
      [nueva[i], nueva[j]] = [nueva[j], nueva[i]];
      if (negocioId) guardarPreferencia(`mesero-orden-categorias-${negocioId}`, nueva.map((c) => c.id));
      return nueva;
    });
  };

  const cambiarOrdenProductos = (v: OrdenProductos) => {
    setOrdenProductos(v);
    if (negocioId) guardarPreferencia(`mesero-orden-productos-${negocioId}`, v);
  };

  const tieneSabores = (p: Producto) => (saboresPorProducto[p.id]?.length ?? 0) > 0;
  const tienePorciones = (p: Producto) => p.porciones_min != null && p.porciones_max != null;

  const etiqueta = (p: Producto) => {
    const partes: string[] = [];
    if (tieneSabores(p)) partes.push(p.max_sabores === 1 ? "1 sabor" : `${p.max_sabores} sabores`);
    if (tienePorciones(p)) partes.push("porciones");
    return partes.length ? partes.join(" · ") : null;
  };

  // ---------- Reglas del mesero (iguales a las de antes) ----------
  const mesaActual = mesas.find((m) => m.id === mesaSeleccionada);
  const esDomicilio = () => !!mesaActual?.numero.toLowerCase().includes("domicilio");
  const esParaLlevar = () => !!mesaActual?.numero.toLowerCase().includes("llevar");
  // La propina sugerida solo aplica a pedidos de mesa (no domicilio ni para llevar)
  const aplicaPropina = () => !!mesaActual && !esDomicilio() && !esParaLlevar();

  const unidades = cesta.reduce((s, i) => s + i.cantidad, 0);
  const calcularTotal = () => cesta.reduce((s, i) => s + i.producto.precio * i.cantidad, 0);
  const calcularPropina = () => (aplicaPropina() ? calcularTotal() * 0.1 : 0);
  const costoEnvio = esDomicilio() && valorDomicilio ? parseFloat(valorDomicilio) || 0 : 0;
  const totalAPagar = calcularTotal() + costoEnvio + calcularPropina();

  // ---------- Cesta ----------
  const claveItem = (producto: Producto, sabores: Sabor[], porciones: number | null, nota: string) =>
    [producto.id, sabores.map((s) => s.id).sort().join("|"), porciones ?? "", nota.trim()].join("#");

  const agregarACesta = (producto: Producto, cantidad: number, sabores: Sabor[], porciones: number | null, nota: string) => {
    const key = claveItem(producto, sabores, porciones, nota);
    setCesta((prev) => {
      const existe = prev.find((i) => i.key === key);
      if (existe) return prev.map((i) => (i.key === key ? { ...i, cantidad: i.cantidad + cantidad } : i));
      return [...prev, { key, producto, cantidad, sabores, porciones, nota: nota.trim() }];
    });
  };

  const cambiarCantidad = (key: string, delta: number) => {
    setCesta((prev) =>
      prev.map((i) => (i.key === key ? { ...i, cantidad: i.cantidad + delta } : i)).filter((i) => i.cantidad > 0)
    );
  };

  const quitar = (key: string) => setCesta((prev) => prev.filter((i) => i.key !== key));

  const abrirNotaItem = (it: ItemCesta) => {
    setNotaItemKey(it.key);
    setNotaTexto(it.nota);
    setNotaCantidad(it.cantidad);
  };

  const itemNota = cesta.find((i) => i.key === notaItemKey) ?? null;

  // Si la nota es solo para algunas unidades, la línea se divide en dos
  const guardarNotaItem = () => {
    if (!itemNota) return;
    const it = itemNota;
    const nota = notaTexto.trim();
    const cant = Math.min(Math.max(1, notaCantidad), it.cantidad);
    const nuevaKey = claveItem(it.producto, it.sabores, it.porciones, nota);

    setCesta((prev) => {
      let lista = prev
        .map((i) => (i.key === it.key ? { ...i, cantidad: i.cantidad - cant } : i))
        .filter((i) => i.cantidad > 0);
      const destino = lista.find((i) => i.key === nuevaKey);
      if (destino) {
        lista = lista.map((i) => (i.key === nuevaKey ? { ...i, cantidad: i.cantidad + cant } : i));
      } else {
        const nueva: ItemCesta = { ...it, key: nuevaKey, nota, cantidad: cant };
        const pos = prev.findIndex((i) => i.key === it.key);
        lista.splice(Math.min(pos + (cant < it.cantidad ? 1 : 0), lista.length), 0, nueva);
      }
      return lista;
    });
    setNotaItemKey(null);
  };

  const tocarProducto = (p: Producto) => {
    if (tieneSabores(p) || tienePorciones(p)) {
      setProdModal(p);
      setSaboresSel([]);
      setPorcionesSel(null);
      setCantidadModal(1);
      setNotaModal("");
      setErrorModal("");
    } else {
      agregarACesta(p, 1, [], null, "");
    }
  };

  // ---------- Modal ----------
  const toggleSabor = (id: string) => {
    if (!prodModal) return;
    const max = prodModal.max_sabores ?? 1;
    setErrorModal("");
    setSaboresSel((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (max === 1) return [id];
      if (prev.length >= max) return prev;
      return [...prev, id];
    });
  };

  const confirmarModal = () => {
    if (!prodModal) return;
    if (tieneSabores(prodModal) && saboresSel.length === 0) {
      setErrorModal("Elige al menos un sabor");
      return;
    }
    if (tienePorciones(prodModal) && porcionesSel === null) {
      setErrorModal("Elige en cuántas porciones cortarla");
      return;
    }
    const disponibles = saboresPorProducto[prodModal.id] ?? [];
    const elegidos = saboresSel.map((id) => disponibles.find((s) => s.id === id)).filter(Boolean) as Sabor[];
    agregarACesta(prodModal, cantidadModal, elegidos, tienePorciones(prodModal) ? porcionesSel : null, notaModal);
    setProdModal(null);
  };

  // ---------- Limpiar todo (igual que antes) ----------
  const limpiarPedido = () => {
    setCesta([]);
    setMesaSeleccionada("");
    setDireccionDomicilio("");
    setValorDomicilio("");
    setMedioPago("");
    setNombreCliente("");
    setNotasPedido("");
    setCestaAbierta(false);
  };

  // ---------- Enviar pedido ----------
  const enviarPedido = async () => {
    // Mismas validaciones y mensajes de antes
    if (!mesaSeleccionada) {
      toast.error("Por favor selecciona una mesa");
      return;
    }
    if (cesta.length === 0) {
      toast.error("El pedido está vacío");
      return;
    }
    if (!medioPago) {
      toast.error("Por favor selecciona un medio de pago");
      return;
    }
    if (!nombreCliente.trim()) {
      toast.error("Por favor ingresa el nombre del cliente");
      return;
    }
    if (esDomicilio()) {
      if (!direccionDomicilio.trim()) {
        toast.error("Por favor ingresa la dirección de entrega");
        return;
      }
      if (!valorDomicilio || parseFloat(valorDomicilio) <= 0) {
        toast.error("Por favor ingresa un valor de domicilio válido");
        return;
      }
    }

    try {
      setEnviando(true);

      const items = cesta.map((item) => ({
        producto_id: item.producto.id,
        cantidad: item.cantidad,
        notas: item.nota || null,
        porciones_elegidas: item.porciones,
        sabor_ids: item.sabores.map((s) => s.id),
      }));

      // Cliente + pedido + productos + sabores en una sola transacción
      const { data: pedidoData, error: errorPedido } = await supabase.rpc("crear_pedido_mesero", {
        p_mesa_id: mesaSeleccionada,
        p_medio_pago: medioPago,
        p_nombre_cliente: nombreCliente.trim(),
        p_notas: notasPedido.trim() || null,
        p_direccion: esDomicilio() ? direccionDomicilio.trim() : null,
        p_valor_domicilio: esDomicilio() ? parseFloat(valorDomicilio) : 0,
        p_items: items,
      });

      if (errorPedido || !pedidoData) throw errorPedido ?? new Error("No se pudo crear el pedido");

      const mesaNumero = mesaActual?.numero;
      const totalFinal = Number(pedidoData.total ?? calcularTotal() + costoEnvio);
      const cliente = nombreCliente.trim();

      limpiarPedido();
      setCategoriaActiva(categorias[0]?.id ?? null);
      setBusqueda("");

      toast.success("¡Pedido enviado exitosamente! 🎉", {
        description: `Mesa ${mesaNumero} - ${cliente} - Total: ${pesos(totalFinal)}`,
        duration: 5000,
      });
    } catch (err: any) {
      console.error("❌ Error enviando pedido:", err);
      toast.error("Error: " + (err?.message || "Error desconocido al enviar el pedido"), { duration: 5000 });
    } finally {
      setEnviando(false);
    }
  };

  // ---------- Render ----------
  if (loading) {
    return (
      <div className="h-[calc(100dvh-65px)] md:h-dvh bg-zinc-950 flex items-center justify-center">
        <Loader2 className="w-10 h-10 animate-spin text-orange-500" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-[calc(100dvh-65px)] md:h-dvh bg-zinc-950 flex items-center justify-center p-6 text-center">
        <p className="text-zinc-200 text-lg max-w-md">{error}</p>
      </div>
    );
  }

  const disponiblesModal = prodModal ? saboresPorProducto[prodModal.id] ?? [] : [];
  const maxModal = prodModal?.max_sabores ?? 1;

  const claseInput =
    "w-full h-12 rounded-xl border border-zinc-700 bg-zinc-950 px-3 text-zinc-50 placeholder:text-zinc-500 outline-none focus:border-orange-500";

  // Contenido de la cesta: se usa en el panel lateral (tablet/PC) y en la hoja (celular)
  const contenidoCesta = (
    <>
      <div className="flex-1 overflow-y-auto px-4 space-y-4 min-h-[100px] pb-4">
        {/* Productos */}
        <div className="space-y-2">
          {cesta.length === 0 && (
            <div className="flex flex-col items-center justify-center gap-2 text-zinc-500 py-6">
              <ShoppingBag className="w-8 h-8" />
              <span className="text-zinc-400">El pedido está vacío</span>
            </div>
          )}
          {cesta.map((it) => (
            <div key={it.key} className="flex items-center gap-3 rounded-2xl border border-zinc-800 bg-zinc-900 p-3">
              <div className="flex items-center gap-1 bg-zinc-950 border border-zinc-800 rounded-xl p-1">
                <button onClick={() => cambiarCantidad(it.key, -1)} aria-label="Restar uno" className="w-10 h-10 rounded-lg bg-zinc-800 flex items-center justify-center">
                  <Minus className="w-4 h-4" />
                </button>
                <span className="w-7 text-center text-lg font-extrabold">{it.cantidad}</span>
                <button onClick={() => cambiarCantidad(it.key, 1)} aria-label="Sumar uno" className="w-10 h-10 rounded-lg bg-zinc-800 flex items-center justify-center">
                  <Plus className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-bold leading-tight">{it.producto.nombre}</p>
                {it.sabores.length > 0 && <p className="text-sm text-purple-300">{it.sabores.map((s) => s.nombre).join(" / ")}</p>}
                {it.porciones && <p className="text-sm text-orange-300">Cortar en {it.porciones} porciones</p>}
                {it.nota && <p className="text-sm text-zinc-400 italic">• {it.nota}</p>}
                <p className="text-sm font-semibold text-green-400">{pesos(it.producto.precio * it.cantidad)}</p>
              </div>
              <div className="flex flex-col gap-1">
                <button
                  onClick={() => abrirNotaItem(it)}
                  aria-label={it.nota ? "Editar nota" : "Agregar nota"}
                  className={`w-11 h-11 rounded-lg flex items-center justify-center border ${
                    it.nota ? "border-orange-500 bg-orange-950/60 text-orange-300" : "border-zinc-700 text-zinc-400 hover:bg-zinc-800"
                  }`}
                >
                  <StickyNote className="w-4 h-4" />
                </button>
                <button onClick={() => quitar(it.key)} aria-label="Quitar del pedido" className="w-11 h-11 rounded-lg flex items-center justify-center hover:bg-zinc-800">
                  <X className="w-4 h-4 text-zinc-400" />
                </button>
              </div>
            </div>
          ))}
        </div>

        {/* Mesa */}
        <section className="space-y-2">
          <h3 className="font-bold text-zinc-200">Mesa</h3>
          <div className="grid grid-cols-4 gap-2">
            {mesas.map((m) => {
              const on = mesaSeleccionada === m.id;
              const especial = /domicilio|llevar/i.test(m.numero);
              return (
                <button
                  key={m.id}
                  onClick={() => setMesaSeleccionada(m.id)}
                  aria-pressed={on}
                  className={`min-h-11 px-1 py-2 rounded-xl text-sm font-bold leading-tight ${especial ? "col-span-2" : ""} ${
                    on ? "bg-orange-950/60 text-orange-300 border-2 border-orange-500" : "bg-zinc-900 text-zinc-300 border border-zinc-700"
                  }`}
                >
                  {m.numero}
                </button>
              );
            })}
          </div>
        </section>

        {/* Domicilio */}
        {esDomicilio() && (
          <section className="space-y-2 rounded-2xl border border-orange-900 bg-orange-950/30 p-3">
            <h3 className="font-bold text-orange-300 flex items-center gap-2">
              <Home className="w-4 h-4" /> Pedido a domicilio
            </h3>
            <input
              placeholder="Dirección: Calle 123 #45-67, Apto 301"
              value={direccionDomicilio}
              onChange={(e) => setDireccionDomicilio(e.target.value)}
              className={claseInput}
            />
            <input
              type="number"
              inputMode="numeric"
              placeholder="Valor del domicilio: 5000"
              value={valorDomicilio}
              onChange={(e) => setValorDomicilio(e.target.value)}
              className={claseInput}
            />
          </section>
        )}

        {/* Medio de pago */}
        <section className="space-y-2">
          <h3 className="font-bold text-zinc-200">Medio de pago</h3>
          <div className="grid grid-cols-4 gap-2">
            {MEDIOS_PAGO.map((m) => {
              const on = medioPago === m.v;
              return (
                <button
                  key={m.v}
                  onClick={() => setMedioPago(m.v)}
                  aria-pressed={on}
                  className={`h-11 rounded-xl text-sm font-semibold ${
                    on ? "bg-orange-950/60 text-orange-300 border-2 border-orange-500" : "bg-zinc-900 text-zinc-300 border border-zinc-700"
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* Cliente y notas */}
        <section className="space-y-2">
          <h3 className="font-bold text-zinc-200">Nombre del cliente</h3>
          <input placeholder="Ej: Juan Pérez" value={nombreCliente} onChange={(e) => setNombreCliente(e.target.value)} className={claseInput} />
        </section>
        <section className="space-y-2">
          <h3 className="font-bold text-zinc-200">Notas del pedido (opcional)</h3>
          <textarea
            placeholder="Ej: Teléfono, cliente pidió que llegue rápido"
            value={notasPedido}
            onChange={(e) => setNotasPedido(e.target.value)}
            className="w-full min-h-[72px] rounded-xl border border-zinc-700 bg-zinc-950 p-3 text-zinc-50 placeholder:text-zinc-500 outline-none focus:border-orange-500 resize-none"
          />
        </section>
      </div>

      {/* Pie fijo: totales y botones */}
      <div className="p-4 border-t border-zinc-800 space-y-2.5 shrink-0">
        <div className="space-y-1 text-sm">
          <div className="flex justify-between text-zinc-400">
            <span>Subtotal</span>
            <span className="font-semibold text-zinc-200">{pesos(calcularTotal())}</span>
          </div>
          {esDomicilio() && costoEnvio > 0 && (
            <div className="flex justify-between text-orange-300">
              <span>Domicilio</span>
              <span className="font-semibold">{pesos(costoEnvio)}</span>
            </div>
          )}
          {aplicaPropina() && (
            <div className="flex justify-between text-zinc-400">
              <span>Propina sugerida (10%)</span>
              <span className="font-semibold text-zinc-200">{pesos(calcularPropina())}</span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-3">
          <div className="leading-tight shrink-0">
            <span className="block text-sm text-zinc-400">Total a pagar</span>
            <span className="block text-2xl font-extrabold text-orange-400">{pesos(totalAPagar)}</span>
          </div>
          <button
            onClick={limpiarPedido}
            disabled={enviando || cesta.length === 0}
            aria-label="Cancelar pedido"
            className="w-14 h-14 shrink-0 rounded-2xl border border-zinc-700 bg-zinc-900 text-zinc-300 flex items-center justify-center disabled:opacity-40"
          >
            <X className="w-6 h-6" />
          </button>
          <button
            onClick={enviarPedido}
            disabled={cesta.length === 0 || enviando || !mesaSeleccionada}
            className="flex-1 h-14 rounded-2xl bg-orange-500 text-zinc-950 text-lg font-extrabold flex items-center justify-center gap-2 disabled:opacity-40"
          >
            {enviando ? <Loader2 className="w-6 h-6 animate-spin" /> : <Send className="w-5 h-5" strokeWidth={2.5} />}
            {enviando ? "Enviando..." : "Enviar"}
          </button>
        </div>
        {!mesaSeleccionada && cesta.length > 0 && <p className="text-xs text-orange-300 text-center">Elige la mesa para enviar</p>}
      </div>
    </>
  );

  return (
    // Alto de pantalla menos el encabezado del layout en celular (en PC el layout no tiene encabezado).
    // contain:inline-size evita que las filas que se deslizan de lado ensanchen la página en celular.
    <div className="h-[calc(100dvh-65px)] md:h-dvh w-full [contain:inline-size] flex flex-col bg-zinc-950 text-zinc-50 overflow-hidden">
      <div className="flex-1 flex min-h-0">
        {/* Productos */}
        <main className="flex-1 min-w-0 overflow-y-auto p-3 sm:p-4 space-y-3">
          {/* Buscador */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-zinc-500" />
            <input
              placeholder="Buscar producto..."
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              className="w-full h-12 rounded-2xl border border-zinc-700 bg-zinc-900 pl-10 pr-10 text-zinc-50 placeholder:text-zinc-500 outline-none focus:border-orange-500 select-text"
            />
            {busqueda && (
              <button onClick={() => setBusqueda("")} aria-label="Borrar búsqueda" className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center hover:bg-zinc-800">
                <X className="w-4 h-4 text-zinc-400" />
              </button>
            )}
          </div>

          {/* Categorías en una fila */}
          {!busqueda && (
            <div className="flex items-center gap-2">
              <nav ref={ruedaHorizontal} aria-label="Categorías" className="flex gap-1.5 sm:gap-2 flex-1 min-w-0 overflow-x-auto pb-1.5 [scrollbar-width:thin] [scrollbar-color:#3f3f46_transparent] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-zinc-700 [&::-webkit-scrollbar-track]:bg-transparent">
                {categorias.map((c, index) => {
                  const activa = c.id === categoriaActiva;
                  if (editandoCategorias) {
                    return (
                      <div key={c.id} className="h-10 sm:h-11 shrink-0 flex items-center gap-0.5 rounded-xl border border-dashed border-orange-500/70 bg-zinc-900 px-0.5 whitespace-nowrap">
                        <button onClick={() => moverCategoria(c.id, -1)} disabled={index === 0} aria-label={`Mover ${c.nombre} a la izquierda`} className="w-9 h-9 rounded-lg flex items-center justify-center hover:bg-zinc-800 disabled:opacity-25">
                          <ChevronLeft className="w-5 h-5" />
                        </button>
                        <span className="px-0.5 text-sm font-bold text-zinc-200 flex items-center gap-1.5">
                          {c.icono && <span aria-hidden="true" className="text-base">{c.icono}</span>}
                          {c.nombre}
                        </span>
                        <button onClick={() => moverCategoria(c.id, 1)} disabled={index === categorias.length - 1} aria-label={`Mover ${c.nombre} a la derecha`} className="w-9 h-9 rounded-lg flex items-center justify-center hover:bg-zinc-800 disabled:opacity-25">
                          <ChevronRight className="w-5 h-5" />
                        </button>
                      </div>
                    );
                  }
                  return (
                    <button
                      key={c.id}
                      onClick={() => setCategoriaActiva(c.id)}
                      aria-pressed={activa}
                      className={`h-10 sm:h-11 shrink-0 whitespace-nowrap px-3 sm:px-3.5 rounded-xl text-sm sm:text-[15px] font-bold border transition flex items-center gap-1.5 ${
                        activa ? "bg-orange-500 border-orange-500 text-zinc-950" : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500"
                      }`}
                    >
                      {c.icono && <span aria-hidden="true" className="text-base sm:text-lg leading-none">{c.icono}</span>}
                      {c.nombre}
                    </button>
                  );
                })}
              </nav>
              <button
                onClick={() => setEditandoCategorias(!editandoCategorias)}
                aria-label={editandoCategorias ? "Terminar de ordenar" : "Editar orden de categorías"}
                className={`h-10 sm:h-11 px-2.5 sm:px-3 rounded-xl border text-xs sm:text-sm font-bold flex items-center gap-1.5 shrink-0 whitespace-nowrap ${
                  editandoCategorias ? "bg-green-600 border-green-600 text-white" : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500"
                }`}
              >
                {editandoCategorias ? <Check className="w-4 h-4" /> : <Pencil className="w-4 h-4" />}
                <span className="hidden sm:inline">{editandoCategorias ? "Listo" : "Editar orden"}</span>
              </button>
            </div>
          )}

          {editandoCategorias && !busqueda && (
            <p className="text-sm text-orange-300">Usa las flechas para mover las categorías. El orden se guarda solo en este dispositivo.</p>
          )}

          {/* Ordenar productos */}
          {!editandoCategorias && (
            <div ref={ruedaHorizontal} className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto pb-1.5 [scrollbar-width:thin] [scrollbar-color:#3f3f46_transparent] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-zinc-700 [&::-webkit-scrollbar-track]:bg-transparent">
              <span className="flex items-center gap-1.5 text-sm text-zinc-400 mr-1 shrink-0">
                <ArrowUpDown className="w-4 h-4" /> Ordenar:
              </span>
              {OPCIONES_ORDEN.map((o) => {
                const on = ordenProductos === o.v;
                return (
                  <button
                    key={o.v}
                    onClick={() => cambiarOrdenProductos(o.v)}
                    aria-pressed={on}
                    className={`h-9 px-2.5 sm:px-3 shrink-0 whitespace-nowrap rounded-lg text-xs sm:text-sm font-semibold border ${
                      on ? "bg-orange-950/60 text-orange-300 border-orange-500" : "bg-zinc-900 text-zinc-300 border-zinc-700"
                    }`}
                  >
                    {o.label}
                  </button>
                );
              })}
            </div>
          )}

          {/* Productos */}
          {productosVisibles.length === 0 ? (
            <div className="text-center py-16 text-zinc-400">
              <Search className="w-10 h-10 mx-auto mb-3 text-zinc-600" />
              {busqueda ? `No hay productos que coincidan con "${busqueda}"` : "No hay productos disponibles"}
            </div>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2.5 sm:gap-3 pt-1">
              {productosVisibles.map((p) => {
                const et = etiqueta(p);
                const enCesta = cesta.filter((i) => i.producto.id === p.id).reduce((s, i) => s + i.cantidad, 0);
                return (
                  <button
                    key={p.id}
                    onClick={() => tocarProducto(p)}
                    className={`relative min-h-[120px] p-3.5 rounded-2xl border bg-zinc-900 text-left flex flex-col justify-between gap-3 active:scale-[0.97] transition ${
                      enCesta > 0 ? "border-orange-500" : "border-zinc-800 hover:border-zinc-600"
                    }`}
                  >
                    {enCesta > 0 && (
                      <span className="absolute -top-2 -right-2 min-w-7 h-7 px-2 rounded-full bg-orange-500 text-zinc-950 text-sm font-extrabold flex items-center justify-center">
                        {enCesta}
                      </span>
                    )}
                    <span className="space-y-0.5">
                      <span className="block text-base font-bold leading-tight line-clamp-2 pr-2">{p.nombre}</span>
                      {busqueda && <span className="block text-xs text-zinc-500">{nombreCategoria(p.categoria_id)}</span>}
                    </span>
                    <span className="flex flex-wrap items-end justify-between gap-x-2 gap-y-1.5">
                      {et ? (
                        <span className="text-xs leading-tight text-orange-300 bg-orange-950/60 border border-orange-900 rounded-lg px-2 py-1">{et}</span>
                      ) : (
                        <span className="text-xs leading-tight text-green-300 bg-green-950/60 border border-green-900 rounded-lg px-2 py-1">Toque y listo</span>
                      )}
                      <span className="text-base font-bold text-green-400 whitespace-nowrap">{pesos(p.precio)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </main>

        {/* Pedido lateral: solo en pantallas anchas */}
        <aside aria-label="Pedido" className="hidden lg:flex lg:w-[380px] xl:w-[420px] shrink-0 border-l border-zinc-800 bg-zinc-900/40 flex-col min-h-0">
          <div className="px-4 pt-3 pb-2 flex items-center justify-between">
            <h2 className="text-xl font-extrabold">Pedido</h2>
            <span className="text-sm text-zinc-400">{unidades ? `${unidades} producto${unidades > 1 ? "s" : ""}` : "Sin productos"}</span>
          </div>
          {contenidoCesta}
        </aside>
      </div>

      {/* Celular / tablet vertical: barra inferior que abre el pedido */}
      <div className="lg:hidden shrink-0 border-t border-zinc-800 bg-zinc-950 px-4 py-3 flex items-center gap-3">
        <div className="leading-tight min-w-0">
          <span className="block text-xs text-zinc-400">{unidades ? `${unidades} producto${unidades > 1 ? "s" : ""}` : "Pedido vacío"}</span>
          <span className="block text-xl font-extrabold text-orange-400">{pesos(calcularTotal())}</span>
        </div>
        <button
          onClick={() => setCestaAbierta(true)}
          disabled={cesta.length === 0}
          className="flex-1 h-14 rounded-2xl bg-orange-500 text-zinc-950 text-lg font-extrabold flex items-center justify-center gap-2 disabled:opacity-40"
        >
          <ShoppingBag className="w-5 h-5" />
          Ver pedido
        </button>
      </div>

      {/* Hoja del pedido en celular */}
      {cestaAbierta && (
        <div className="lg:hidden fixed inset-0 z-[60] bg-black/70 flex items-end" onClick={() => setCestaAbierta(false)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Pedido"
            className="w-full max-h-[92dvh] rounded-t-3xl border-t border-zinc-700 bg-zinc-950 text-zinc-50 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 pt-3 pb-2 flex items-center justify-between shrink-0">
              <div>
                <h2 className="text-xl font-extrabold">Pedido</h2>
                <span className="text-sm text-zinc-400">{unidades ? `${unidades} producto${unidades > 1 ? "s" : ""}` : "Sin productos"}</span>
              </div>
              <button onClick={() => setCestaAbierta(false)} aria-label="Cerrar pedido" className="w-12 h-12 rounded-xl border border-zinc-700 bg-zinc-900 flex items-center justify-center">
                <X className="w-5 h-5" />
              </button>
            </div>
            {contenidoCesta}
          </div>
        </div>
      )}

      {/* Modal sabores / porciones */}
      {prodModal && (
        <div className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center p-4" onClick={() => setProdModal(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={prodModal.nombre}
            className="w-full max-w-2xl max-h-full overflow-y-auto rounded-3xl border border-zinc-700 bg-zinc-900 text-zinc-50 p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-2xl font-extrabold">{prodModal.nombre}</h2>
                <p className="text-green-400 font-semibold">{pesos(prodModal.precio)}</p>
              </div>
              <button onClick={() => setProdModal(null)} aria-label="Cerrar" className="w-12 h-12 rounded-xl border border-zinc-700 bg-zinc-950 flex items-center justify-center">
                <X className="w-5 h-5" />
              </button>
            </div>

            {disponiblesModal.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-baseline justify-between">
                  <h3 className="font-bold">Sabores</h3>
                  <span className="text-sm text-zinc-400">{maxModal === 1 ? "Elige 1" : `Hasta ${maxModal} · ${saboresSel.length} de ${maxModal}`}</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  {disponiblesModal.map((s) => {
                    const on = saboresSel.includes(s.id);
                    const lleno = !on && maxModal > 1 && saboresSel.length >= maxModal;
                    return (
                      <button
                        key={s.id}
                        onClick={() => toggleSabor(s.id)}
                        disabled={lleno}
                        aria-pressed={on}
                        className={`min-h-[60px] px-2 rounded-2xl font-bold transition ${
                          on ? "bg-purple-950 text-purple-200 border-2 border-purple-500" : "bg-zinc-950 text-zinc-300 border border-zinc-700"
                        } disabled:opacity-35`}
                      >
                        {s.nombre}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {tienePorciones(prodModal) && (
              <section className="space-y-2.5">
                <h3 className="font-bold">¿En cuántas porciones la cortamos?</h3>
                <div className="grid grid-cols-4 gap-2.5">
                  {opcionesPorciones(prodModal.porciones_min!, prodModal.porciones_max!).map((n) => {
                    const on = porcionesSel === n;
                    return (
                      <button
                        key={n}
                        onClick={() => { setPorcionesSel(n); setErrorModal(""); }}
                        aria-pressed={on}
                        className={`h-14 rounded-2xl text-lg font-extrabold ${
                          on ? "bg-orange-950/60 text-orange-300 border-2 border-orange-500" : "bg-zinc-950 text-zinc-300 border border-zinc-700"
                        }`}
                      >
                        {n}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            <div className="flex flex-wrap items-end gap-4">
              <div className="space-y-2">
                <h3 className="font-bold">Cantidad</h3>
                <div className="flex items-center gap-1.5 bg-zinc-950 border border-zinc-700 rounded-2xl p-1">
                  <button onClick={() => setCantidadModal(Math.max(1, cantidadModal - 1))} aria-label="Restar uno" className="w-12 h-12 rounded-xl bg-zinc-800 flex items-center justify-center">
                    <Minus className="w-5 h-5" />
                  </button>
                  <span className="w-10 text-center text-xl font-extrabold">{cantidadModal}</span>
                  <button onClick={() => setCantidadModal(cantidadModal + 1)} aria-label="Sumar uno" className="w-12 h-12 rounded-xl bg-zinc-800 flex items-center justify-center">
                    <Plus className="w-5 h-5" />
                  </button>
                </div>
              </div>
              <label className="flex-1 min-w-[200px] space-y-1">
                <span className="text-sm text-zinc-400">Nota (opcional)</span>
                <input value={notaModal} onChange={(e) => setNotaModal(e.target.value)} placeholder="Ej: bien tostada" className={claseInput} />
              </label>
            </div>

            {errorModal && <p role="alert" className="text-red-300 text-sm">{errorModal}</p>}

            <div className="flex gap-3">
              <button onClick={() => setProdModal(null)} className="flex-1 h-14 rounded-2xl border border-zinc-700 bg-zinc-950 text-zinc-300 text-lg font-bold">
                Cancelar
              </button>
              <button onClick={confirmarModal} className="flex-[2] h-14 rounded-2xl bg-orange-500 text-zinc-950 text-lg font-extrabold">
                Agregar al pedido
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de nota para una línea del pedido */}
      {itemNota && (
        <div className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center p-4" onClick={() => setNotaItemKey(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Nota para ${itemNota.producto.nombre}`}
            className="w-full max-w-lg rounded-3xl border border-zinc-700 bg-zinc-900 text-zinc-50 p-6 space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-2xl font-extrabold">Nota</h2>
                <p className="text-zinc-400">
                  {itemNota.cantidad}x {itemNota.producto.nombre}
                  {itemNota.sabores.length > 0 && ` · ${itemNota.sabores.map((s) => s.nombre).join(" / ")}`}
                </p>
              </div>
              <button onClick={() => setNotaItemKey(null)} aria-label="Cerrar" className="w-12 h-12 rounded-xl border border-zinc-700 bg-zinc-950 flex items-center justify-center">
                <X className="w-5 h-5" />
              </button>
            </div>

            <label className="block space-y-1">
              <span className="text-sm text-zinc-400">¿Qué le cambiamos?</span>
              <input
                autoFocus
                value={notaTexto}
                onChange={(e) => setNotaTexto(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") guardarNotaItem(); }}
                placeholder="Ej: sin cebolla"
                className="w-full h-14 rounded-xl border border-zinc-700 bg-zinc-950 px-4 text-lg text-zinc-50 outline-none focus:border-orange-500"
              />
            </label>

            {itemNota.cantidad > 1 && (
              <div className="space-y-2">
                <span className="block text-sm text-zinc-400">¿A cuántas unidades?</span>
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1.5 bg-zinc-950 border border-zinc-700 rounded-2xl p-1">
                    <button onClick={() => setNotaCantidad(Math.max(1, notaCantidad - 1))} aria-label="Menos unidades" className="w-12 h-12 rounded-xl bg-zinc-800 flex items-center justify-center">
                      <Minus className="w-5 h-5" />
                    </button>
                    <span className="w-10 text-center text-xl font-extrabold">{notaCantidad}</span>
                    <button onClick={() => setNotaCantidad(Math.min(itemNota.cantidad, notaCantidad + 1))} aria-label="Más unidades" className="w-12 h-12 rounded-xl bg-zinc-800 flex items-center justify-center">
                      <Plus className="w-5 h-5" />
                    </button>
                  </div>
                  <span className="text-sm text-zinc-400">{notaCantidad === itemNota.cantidad ? "A todas" : `${notaCantidad} de ${itemNota.cantidad}`}</span>
                </div>
              </div>
            )}

            <div className="flex gap-3">
              {itemNota.nota ? (
                <button onClick={() => { setNotaTexto(""); setNotaCantidad(itemNota.cantidad); }} className="flex-1 h-14 rounded-2xl border border-zinc-700 bg-zinc-950 text-zinc-300 text-lg font-bold">
                  Borrar nota
                </button>
              ) : (
                <button onClick={() => setNotaItemKey(null)} className="flex-1 h-14 rounded-2xl border border-zinc-700 bg-zinc-950 text-zinc-300 text-lg font-bold">
                  Cancelar
                </button>
              )}
              <button onClick={guardarNotaItem} className="flex-[2] h-14 rounded-2xl bg-orange-500 text-zinc-950 text-lg font-extrabold">
                Guardar nota
              </button>
            </div>
          </div>
        </div>
      )}

      <Toaster position="top-center" richColors />
    </div>
  );
}
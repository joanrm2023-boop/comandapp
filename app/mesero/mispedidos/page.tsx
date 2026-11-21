"use client";

import { useState, useEffect, useMemo } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Clock, Loader2, Home, ShoppingBag, TrendingUp, Search, Calendar, Plus, Minus, StickyNote } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { toast, Toaster } from "sonner";

// Tipos
interface Pedido {
  id: string;
  numero_pedido: number | null;
  total: number;
  estado: string;
  es_domicilio: boolean;
  direccion_domicilio: string | null;
  valor_domicilio: number;
  medio_pago: string;
  notas?: string | null; // 🆕 nota general del pedido (solo para mostrar)
  created_at: string;
  negocio_id: string;
  mesas: {
    numero: string;
  };
  clientes: {
    nombre: string;
  } | null;
  detalle_pedidos: Array<{
    id: string;
    cantidad: number;
    notas: string | null;
    porciones_elegidas?: number | null; // 🆕 solo para mostrar
    productos: {
      nombre: string;
      precio: number;
    };
    detalle_pedido_sabores?: Array<{ // 🆕 solo para mostrar
      sabores: { nombre: string } | null;
    }>;
  }>;
}

interface Categoria {
  id: string;
  nombre: string;
  icono: string;
  color: string;
  activo: boolean;
}

interface Producto {
  id: string;
  nombre: string;
  precio: number;
  activo: boolean;
  categoria_id: string;
  categorias?: {
    id: string;
    nombre: string;
    icono: string;
    color: string;
  } | null;
}

interface ItemPedido {
  producto: Producto;
  cantidad: number;
  notas: string;
}

interface GrupoProductos {
  productos: Producto[];
  config: {
    icono: string;
    color: string;
  };
}

// 🆕 CAMBIO 1: Modificar interfaz de estadísticas (solo visual)
interface EstadisticasVentas {
  cantidadPedidos: number;
  totalItems: number;
  promedioItems: number;
}

export default function VentasMeseroPage() {
  const [pedidos, setPedidos] = useState<Pedido[]>([]);
  const [loading, setLoading] = useState(true);
  const [filtroFecha, setFiltroFecha] = useState("hoy");
  const [fechaInicio, setFechaInicio] = useState("");
  const [fechaFin, setFechaFin] = useState("");
  const [busqueda, setBusqueda] = useState("");
  const [nombreMesero, setNombreMesero] = useState("");

  // 🆕 Estados para agregar productos
  const [modalAgregarOpen, setModalAgregarOpen] = useState(false);
  const [pedidoSeleccionado, setPedidoSeleccionado] = useState<Pedido | null>(null);
  const [productosAdicionales, setProductosAdicionales] = useState<ItemPedido[]>([]);
  const [productos, setProductos] = useState<Producto[]>([]);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [busquedaProductos, setBusquedaProductos] = useState("");
  const [agregando, setAgregando] = useState(false);
  
  // Modal de notas para producto individual
  const [modalNotasOpen, setModalNotasOpen] = useState(false);
  const [productoSeleccionado, setProductoSeleccionado] = useState<Producto | null>(null);
  const [cantidadTemp, setCantidadTemp] = useState(1);
  const [notasTemp, setNotasTemp] = useState("");

  const obtenerRangoFechas = () => {
    const ahora = new Date();
    let inicio = new Date();
    let fin = new Date();

    switch (filtroFecha) {
      case "hoy":
        inicio.setHours(0, 0, 0, 0);
        fin.setHours(23, 59, 59, 999);
        break;
      case "ayer":
        inicio.setDate(ahora.getDate() - 1);
        inicio.setHours(0, 0, 0, 0);
        fin.setDate(ahora.getDate() - 1);
        fin.setHours(23, 59, 59, 999);
        break;
      case "semana":
        inicio.setDate(ahora.getDate() - 7);
        inicio.setHours(0, 0, 0, 0);
        fin.setHours(23, 59, 59, 999);
        break;
      case "mes":
        inicio.setDate(1);
        inicio.setHours(0, 0, 0, 0);
        fin.setHours(23, 59, 59, 999);
        break;
      case "personalizado":
        if (fechaInicio && fechaFin) {
          inicio = new Date(fechaInicio);
          inicio.setHours(0, 0, 0, 0);
          fin = new Date(fechaFin);
          fin.setHours(23, 59, 59, 999);
        }
        break;
    }

    return { inicio, fin };
  };

  useEffect(() => {
    cargarVentas();
  }, [filtroFecha, fechaInicio, fechaFin]);

  useEffect(() => {
    console.log('🟢 MESERO: Configurando Realtime para impresión');
    
    const setupRealtime = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { data: usuarioData } = await supabase
        .from('usuarios')
        .select('negocio_id')
        .eq('auth_user_id', user.id)
        .single();

      if (!usuarioData) return;

      const negocioId = usuarioData.negocio_id;

      // 🔥 Escuchar UPDATES en pedidos (cuando se agregan productos)
      const subscription = supabase
        .channel('mesero-pedidos-updates')
        .on('postgres_changes', 
          { 
            event: 'UPDATE',
            schema: 'public', 
            table: 'pedidos',
            filter: `negocio_id=eq.${negocioId}`
          },
          (payload) => {
            console.log('🟢 MESERO: Pedido actualizado:', payload.new);
            
            if (payload.old.total !== payload.new.total) {
              console.log('🟢 MESERO: Total cambió, reimprimiendo...');
              imprimirPedidoAutomatico(payload.new.id);
            }
          }
        )
        .subscribe((status) => {
          console.log('🟢 MESERO: Estado Realtime:', status);
        });

      return () => {
        console.log('🟢 MESERO: Limpiando suscripción Realtime');
        subscription.unsubscribe();
      };
    };

    setupRealtime();
  }, []);

  const cargarVentas = async () => {
    try {
      setLoading(true);

      const { data: { user } } = await supabase.auth.getUser();
      
      if (!user) {
        setLoading(false);
        return;
      }

      const { data: usuarioData, error: usuarioError } = await supabase
        .from('usuarios')
        .select('id, nombre, negocio_id')
        .eq('auth_user_id', user.id)
        .single();

      if (usuarioError || !usuarioData) {
        console.error('Error obteniendo usuario');
        setLoading(false);
        return;
      }

      setNombreMesero(usuarioData.nombre);
      const { inicio, fin } = obtenerRangoFechas();

      const { data, error } = await supabase
        .from('pedidos')
        .select(`
          *,
          mesas (numero),
          clientes (nombre),
          detalle_pedidos (
            id,
            cantidad,
            notas,
            porciones_elegidas,
            productos (nombre, precio),
            detalle_pedido_sabores (
              sabores ( nombre )
            )
          )
        `)
        .eq('mesero_id', usuarioData.id)
        .eq('estado', 'vendido')
        .gte('created_at', inicio.toISOString())
        .lte('created_at', fin.toISOString())
        .order('created_at', { ascending: false });

      if (error) throw error;

      setPedidos(data as any || []);
    } catch (error) {
      console.error('Error cargando ventas:', error);
    } finally {
      setLoading(false);
    }
  };

  const abrirModalAgregarProductos = async (pedido: Pedido) => {
    setPedidoSeleccionado(pedido);
    
    if (productos.length === 0) {
      await cargarMenuCompleto();
    }
    
    setModalAgregarOpen(true);
  };

  const cargarMenuCompleto = async () => {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { data: usuarioData } = await supabase
        .from('usuarios')
        .select('negocio_id')
        .eq('auth_user_id', user.id)
        .single();

      if (!usuarioData) return;

      const { data: productosData } = await supabase
        .from('productos')
        .select(`
          id,
          nombre,
          precio,
          activo,
          categoria_id,
          categorias (id, nombre, icono, color)
        `)
        .eq('activo', true)
        .eq('negocio_id', usuarioData.negocio_id)
        .order('nombre');

      const { data: categoriasData } = await supabase
        .from('categorias')
        .select('*')
        .eq('activo', true)
        .eq('negocio_id', usuarioData.negocio_id)
        .order('nombre');

      setProductos(productosData as any || []);
      setCategorias(categoriasData as any || []);
    } catch (error) {
      console.error('Error cargando menú:', error);
    }
  };

  const agregarProductoConNotas = (producto: Producto) => {
    setProductoSeleccionado(producto);
    
    const itemExistente = productosAdicionales.find(item => item.producto.id === producto.id);
    if (itemExistente) {
      setCantidadTemp(itemExistente.cantidad);
      setNotasTemp(itemExistente.notas);
    } else {
      setCantidadTemp(1);
      setNotasTemp("");
    }
    
    setModalNotasOpen(true);
  };

  const confirmarProductoConNotas = () => {
    if (!productoSeleccionado || cantidadTemp <= 0) return;

    setProductosAdicionales(prev => {
      const existe = prev.find(item => item.producto.id === productoSeleccionado.id);
      
      if (existe) {
        return prev.map(item =>
          item.producto.id === productoSeleccionado.id
            ? { ...item, cantidad: cantidadTemp, notas: notasTemp }
            : item
        );
      }
      
      return [...prev, { 
        producto: productoSeleccionado, 
        cantidad: cantidadTemp,
        notas: notasTemp 
      }];
    });

    setModalNotasOpen(false);
    setProductoSeleccionado(null);
    setCantidadTemp(1);
    setNotasTemp("");
  };

  const agregarProductosAlPedido = async () => {
    if (!pedidoSeleccionado || productosAdicionales.length === 0) {
      toast.error('Debes seleccionar al menos un producto');
      return;
    }

    try {
      setAgregando(true);

      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        setAgregando(false);
        return;
      }

      const { data: usuarioData } = await supabase
        .from('usuarios')
        .select('id, nombre')
        .eq('auth_user_id', user.id)
        .single();

      if (!usuarioData) {
        setAgregando(false);
        return;
      }

      const nuevosDetalles = productosAdicionales.map(item => ({
        pedido_id: pedidoSeleccionado.id,
        producto_id: item.producto.id,
        cantidad: item.cantidad,
        precio_unitario: item.producto.precio,
        subtotal: item.producto.precio * item.cantidad,
        notas: item.notas || null
      }));

      const { error: errorDetalles } = await supabase
        .from('detalle_pedidos')
        .insert(nuevosDetalles);

      if (errorDetalles) throw errorDetalles;

      const totalAdicional = productosAdicionales.reduce(
        (sum, item) => sum + (item.producto.precio * item.cantidad), 
        0
      );

      const nuevoTotal = pedidoSeleccionado.total + totalAdicional;

      const { error: errorUpdate } = await supabase
        .from('pedidos')
        .update({ 
          total: nuevoTotal,
          mesero_modificado_id: usuarioData.id
        })
        .eq('id', pedidoSeleccionado.id);

      if (errorUpdate) throw errorUpdate;

      const impresoraDisponible = await reimprimirPedidoConNuevos(pedidoSeleccionado.id);

      setProductosAdicionales([]);
      setModalAgregarOpen(false);
      setPedidoSeleccionado(null);
      setBusquedaProductos("");
      await cargarVentas();

      if (impresoraDisponible) {
        toast.success('✅ Productos agregados e impresión enviada', {
          duration: 4000
        });
      } else {
        toast.success('✅ Productos agregados (impresora no disponible)', {
          description: 'Los productos se agregaron correctamente. Puedes reimprimir manualmente desde Admin.',
          duration: 5000
        });
      }
    } catch (error) {
      console.error('Error agregando productos:', error);
      toast.error('Error al agregar productos');
    } finally {
      setAgregando(false);
    }
  };

  const reimprimirPedidoConNuevos = async (pedidoId: string): Promise<boolean> => {
    try {
      console.log('🔁 Reimprimiendo pedido con productos nuevos:', pedidoId);

      const { data: pedido } = await supabase
        .from('pedidos')
        .select(`
          *,
          mesas (numero),
          clientes (nombre),
          detalle_pedidos (
            cantidad,
            notas,
            productos (nombre, precio)
          )
        `)
        .eq('id', pedidoId)
        .single();

      if (pedido && pedido.mesero_id) {
        const { data: meseroData } = await supabase
          .from('usuarios')
          .select('nombre')
          .eq('id', pedido.mesero_id)
          .single();
        
        pedido.usuarios = meseroData;
      }

      if (!pedido) return false;

      const { data: negocioData } = await supabase
        .from('negocios')
        .select('nombre, telefono, direccion, ciudad, nombre_sede')
        .eq('id', pedido.negocio_id)
        .single();

      const numeroPedido = pedido.numero_pedido || pedido.id.slice(-6).toUpperCase();
      
      const ahora = new Date(pedido.created_at);
      const dia = ahora.getDate().toString().padStart(2, '0');
      const mes = (ahora.getMonth() + 1).toString().padStart(2, '0');
      const anio = ahora.getFullYear();
      let hora = ahora.getHours();
      const minutos = ahora.getMinutes().toString().padStart(2, '0');
      const ampm = hora >= 12 ? 'PM' : 'AM';
      hora = hora % 12 || 12;
      const fechaFormateada = `${dia}/${mes}/${anio}, ${hora}:${minutos} ${ampm}`;

      const datosImpresion = {
        id: pedido.id,
        numero: numeroPedido,
        mesa: pedido.mesas?.numero || 'N/A',
        mesero: pedido.usuarios?.nombre || 'N/A',
        cliente: pedido.clientes?.nombre || 'N/A',
        fecha: fechaFormateada,
        items: pedido.detalle_pedidos.map((d: any) => ({
          cantidad: d.cantidad,
          nombre: d.productos.nombre,
          precio: d.productos.precio,
          notas: d.notas
        })),
        total: pedido.total,
        es_domicilio: pedido.es_domicilio,
        direccion: pedido.direccion_domicilio,
        valor_domicilio: pedido.valor_domicilio,
        medio_pago: pedido.medio_pago,
        notas: pedido.notas || null
      };

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000);

      const response = await fetch('http://localhost:3001/print', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          pedido: datosImpresion,
          negocio: {
            nombre: negocioData?.nombre || 'DishHub',
            telefono: negocioData?.telefono || null,
            direccion: negocioData?.direccion || null,
            ciudad: negocioData?.ciudad || null,
            nombre_sede: negocioData?.nombre_sede || null
          }
        }),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      const resultado = await response.json();
      
      if (resultado.success) {
        console.log('✅ Pedido reimpreso con productos nuevos');
        return true;
      } else {
        console.error('⚠️ Error al imprimir:', resultado.error);
        return false;
      }
    } catch (error: any) {
      if (error.name === 'AbortError' || error.message?.includes('fetch')) {
        console.log('⚠️ Servidor de impresión no disponible');
        return false;
      }
      console.error('Error reimprimiendo:', error);
      return false;
    }
  };

  const imprimirPedidoAutomatico = async (pedidoId: string) => {
    try {
      console.log('🖨️ MESERO: Imprimiendo pedido automáticamente:', pedidoId);
      
      const { data: pedido, error } = await supabase
        .from('pedidos')
        .select(`
          *,
          negocio_id,
          mesas (numero),
          clientes (nombre),
          detalle_pedidos (
            cantidad,
            notas,
            productos (nombre, precio)
          )
        `)
        .eq('id', pedidoId)
        .single();

      if (error || !pedido) {
        console.error('❌ MESERO: Error obteniendo pedido:', error);
        return;
      }

      if (pedido.mesero_id) {
        const { data: meseroData } = await supabase
          .from('usuarios')
          .select('nombre')
          .eq('id', pedido.mesero_id)
          .single();
        
        pedido.usuarios = meseroData;
      }

      const { data: negocioData } = await supabase
        .from('negocios')
        .select('nombre, telefono, direccion, ciudad, nombre_sede')
        .eq('id', pedido.negocio_id)
        .single();

      const numeroPedido = pedido.numero_pedido || pedido.id.slice(-6).toUpperCase();

      const ahora = new Date(pedido.created_at);
      const dia = ahora.getDate().toString().padStart(2, '0');
      const mes = (ahora.getMonth() + 1).toString().padStart(2, '0');
      const anio = ahora.getFullYear();
      let hora = ahora.getHours();
      const minutos = ahora.getMinutes().toString().padStart(2, '0');
      const ampm = hora >= 12 ? 'PM' : 'AM';
      hora = hora % 12 || 12;
      const fechaFormateada = `${dia}/${mes}/${anio}, ${hora}:${minutos} ${ampm}`;

      const datosImpresion = {
        id: pedido.id,
        numero: numeroPedido,
        mesa: pedido.mesas?.numero || 'N/A',
        mesero: pedido.usuarios?.nombre || 'N/A',
        cliente: pedido.clientes?.nombre || 'N/A',
        fecha: fechaFormateada,
        items: pedido.detalle_pedidos.map((d: any) => ({
          cantidad: d.cantidad,
          nombre: d.productos.nombre,
          precio: d.productos.precio,
          notas: d.notas
        })),
        total: pedido.total,
        es_domicilio: pedido.es_domicilio,
        direccion: pedido.direccion_domicilio,
        valor_domicilio: pedido.valor_domicilio,
        medio_pago: pedido.medio_pago,
        notas: pedido.notas || null
      };

      console.log('🖨️ MESERO: Enviando a imprimir...');

      const response = await fetch('http://localhost:3001/print', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          pedido: datosImpresion,
          negocio: {
            nombre: negocioData?.nombre || 'DishHub',
            telefono: negocioData?.telefono || null,
            direccion: negocioData?.direccion || null,
            ciudad: negocioData?.ciudad || null,
            nombre_sede: negocioData?.nombre_sede || null
          }
        })
      });

      const resultado = await response.json();
      
      if (resultado.success) {
        console.log('✅ MESERO: Pedido impreso automáticamente');
      } else {
        console.error('⚠️ MESERO: Error al imprimir:', resultado.error);
      }
      
    } catch (error) {
      console.error('❌ MESERO: Error en impresión automática:', error);
    }
  };

  const productosFiltradosModal = useMemo(() => {
    return productos.filter((p) => {
      const busquedaLower = busquedaProductos.toLowerCase();
      const nombreProducto = p.nombre.toLowerCase();
      const categoriaNombre = p.categorias?.nombre?.toLowerCase() || '';
      
      return nombreProducto.includes(busquedaLower) || categoriaNombre.includes(busquedaLower);
    });
  }, [busquedaProductos, productos]);

  const productosAgrupadosModal = useMemo(() => {
    const grupos: Record<string, GrupoProductos> = {};
    
    productosFiltradosModal.forEach((producto) => {
      const catNombre = producto.categorias?.nombre ?? "Sin categoría";
      
      if (!grupos[catNombre]) {
        grupos[catNombre] = {
          productos: [],
          config: {
            icono: producto.categorias?.icono ?? "📦",
            color: producto.categorias?.color ?? "from-gray-500 to-gray-600"
          }
        };
      }
      
      grupos[catNombre].productos.push(producto);
    });
    
    Object.keys(grupos).forEach(catNombre => {
      grupos[catNombre].productos.sort((a, b) => b.precio - a.precio);
    });
    
    const gruposOrdenados = Object.keys(grupos)
      .sort((a, b) => a.localeCompare(b))
      .reduce((acc, key) => {
        acc[key] = grupos[key];
        return acc;
      }, {} as Record<string, GrupoProductos>);
    
    return gruposOrdenados;
  }, [productosFiltradosModal]);

  const getTipoPedido = (pedido: Pedido): 'mesa' | 'domicilio' | 'para_llevar' => {
    const mesaNumero = pedido.mesas.numero.toLowerCase();
    
    if (mesaNumero.includes('domicilio')) return 'domicilio';
    if (mesaNumero.includes('llevar') || mesaNumero.includes('vitrina')) return 'para_llevar';
    return 'mesa';
  };

  const pedidosFiltrados = pedidos.filter(pedido => {
    if (busqueda.trim()) {
      const searchLower = busqueda.toLowerCase();
      const numeroPedido = pedido.numero_pedido?.toString() || pedido.id.slice(-6);
      const nombreCliente = pedido.clientes?.nombre?.toLowerCase() || '';
      const mesaNumero = pedido.mesas.numero.toLowerCase();

      return (
        numeroPedido.includes(searchLower) ||
        nombreCliente.includes(searchLower) ||
        mesaNumero.includes(searchLower)
      );
    }
    return true;
  });

  // 🆕 CAMBIO 2: Calcular estadísticas SIN PRECIOS (solo cantidades)
  const estadisticas: EstadisticasVentas = useMemo(() => {
    const cantidadPedidos = pedidosFiltrados.length;
    
    // Calcular total de items vendidos
    const totalItems = pedidosFiltrados.reduce((sum, pedido) => {
      return sum + pedido.detalle_pedidos.reduce((itemSum, detalle) => {
        return itemSum + detalle.cantidad;
      }, 0);
    }, 0);
    
    const promedioItems = cantidadPedidos > 0 ? totalItems / cantidadPedidos : 0;

    return {
      cantidadPedidos,
      totalItems,
      promedioItems
    };
  }, [pedidosFiltrados]);

  const formatearHora = (fecha: string) => {
    return new Date(fecha).toLocaleTimeString('es-CO', { 
      hour: '2-digit', 
      minute: '2-digit' 
    });
  };

  const formatearFecha = (fecha: string) => {
    return new Date(fecha).toLocaleDateString('es-CO', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  };

  // ---------- Solo presentación (colores e íconos del diseño oscuro) ----------
  const getIconoTipo = (pedido: Pedido) => {
    const tipo = getTipoPedido(pedido);
    
    if (tipo === 'domicilio') {
      return <Home className="w-6 h-6 text-orange-400" />;
    }
    if (tipo === 'para_llevar') {
      return <ShoppingBag className="w-6 h-6 text-zinc-300" />;
    }
    return (
      <span className="text-xl font-extrabold text-orange-400">
        {pedido.mesas.numero.replace(/\D/g, '') || pedido.mesas.numero}
      </span>
    );
  };

  const getColorFondo = (pedido: Pedido) => {
    const tipo = getTipoPedido(pedido);
    
    if (tipo === 'domicilio') return 'bg-orange-950/60 border-orange-900';
    if (tipo === 'para_llevar') return 'bg-zinc-800 border-zinc-700';
    return 'bg-orange-950/40 border-orange-900/60';
  };

  const getTitulo = (pedido: Pedido) => {
    const tipo = getTipoPedido(pedido);
    
    if (tipo === 'domicilio') return '🏠 Domicilio';
    if (tipo === 'para_llevar') return '🛍️ Para Llevar';
    // Si la mesa ya se llama "Mesa 4", no se repite la palabra
    return /^mesa/i.test(pedido.mesas.numero) ? pedido.mesas.numero : `Mesa ${pedido.mesas.numero}`;
  };

  const getNumeroPedido = (pedido: Pedido) => {
    if (pedido.numero_pedido) return `#${pedido.numero_pedido}`;
    return `#${pedido.id.slice(-6).toUpperCase()}`;
  };

  const getIconoMedioPago = (medioPago: string) => {
    switch (medioPago) {
      case 'efectivo': return '💵';
      case 'nequi': return '📱';
      case 'daviplata': return '📲';
      case 'bold': return '💳';
      default: return '💰';
    }
  };

  // Filtros de fecha (mismos valores de siempre; solo se dibujan con un map)
  const FILTROS_FECHA = [
    { v: "hoy", label: "Hoy" },
    { v: "ayer", label: "Ayer" },
    { v: "semana", label: "Semana" },
    { v: "mes", label: "Mes" },
    { v: "personalizado", label: "Rango" },
  ];

  const claseChip = (on: boolean) =>
    `h-10 px-4 shrink-0 whitespace-nowrap rounded-xl text-sm font-semibold border transition ${
      on ? "bg-orange-500 border-orange-500 text-zinc-950" : "bg-zinc-900 border-zinc-700 text-zinc-300 hover:border-zinc-500"
    }`;

  const claseFecha =
    "w-full h-11 px-3 rounded-xl border border-zinc-700 bg-zinc-950 text-zinc-50 outline-none focus:border-orange-500 [color-scheme:dark]";

  if (loading) {
    return (
      <div className="min-h-full bg-zinc-950 flex items-center justify-center py-32">
        <div className="text-center">
          <Loader2 className="w-10 h-10 animate-spin text-orange-500 mx-auto mb-4" />
          <p className="text-zinc-400">Cargando pedidos...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-full w-full [contain:inline-size] bg-zinc-950 text-zinc-50 p-3 sm:p-6">
      <div className="max-w-7xl mx-auto space-y-4">
        {/* Encabezado */}
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-xl bg-orange-500 flex items-center justify-center shrink-0">
            <TrendingUp className="w-6 h-6 text-zinc-950" />
          </div>
          <div className="min-w-0">
            <h1 className="text-2xl font-extrabold">Mis Pedidos</h1>
            <p className="text-sm text-zinc-400 truncate">
              {nombreMesero} · {pedidosFiltrados.length} {pedidosFiltrados.length === 1 ? 'venta' : 'ventas'}
            </p>
          </div>
        </div>

        {/* Estadísticas (sin precios) */}
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-3 sm:p-4">
            <div className="flex items-center justify-between text-xs sm:text-sm text-zinc-400 mb-1">
              Pedidos <ShoppingBag className="w-4 h-4 text-orange-400 hidden sm:block" />
            </div>
            <p className="text-2xl sm:text-3xl font-extrabold text-orange-400">{estadisticas.cantidadPedidos}</p>
          </div>
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-3 sm:p-4">
            <div className="flex items-center justify-between text-xs sm:text-sm text-zinc-400 mb-1">
              Items <TrendingUp className="w-4 h-4 text-orange-400 hidden sm:block" />
            </div>
            <p className="text-2xl sm:text-3xl font-extrabold">{estadisticas.totalItems}</p>
          </div>
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-3 sm:p-4">
            <div className="flex items-center justify-between text-xs sm:text-sm text-zinc-400 mb-1">
              Items/pedido <Clock className="w-4 h-4 text-orange-400 hidden sm:block" />
            </div>
            <p className="text-2xl sm:text-3xl font-extrabold">{estadisticas.promedioItems.toFixed(1)}</p>
          </div>
        </div>

        {/* Filtros */}
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-zinc-500" />
            <input
              type="text"
              placeholder="Buscar por número, cliente o mesa..."
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              className="w-full h-12 rounded-2xl border border-zinc-700 bg-zinc-900 pl-10 pr-3 text-zinc-50 placeholder:text-zinc-500 outline-none focus:border-orange-500"
            />
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {FILTROS_FECHA.map((f) => (
              <button key={f.v} onClick={() => setFiltroFecha(f.v)} aria-pressed={filtroFecha === f.v} className={claseChip(filtroFecha === f.v)}>
                {f.label}
              </button>
            ))}
          </div>

          {filtroFecha === "personalizado" && (
            <div className="grid grid-cols-2 gap-3 rounded-2xl border border-zinc-800 bg-zinc-900 p-3">
              <label className="space-y-1">
                <span className="block text-xs text-zinc-400">Fecha inicio</span>
                <input type="date" value={fechaInicio} onChange={(e) => setFechaInicio(e.target.value)} className={claseFecha} />
              </label>
              <label className="space-y-1">
                <span className="block text-xs text-zinc-400">Fecha fin</span>
                <input type="date" value={fechaFin} onChange={(e) => setFechaFin(e.target.value)} className={claseFecha} />
              </label>
            </div>
          )}
        </div>

        {/* Lista de pedidos */}
        {pedidosFiltrados.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {pedidosFiltrados.map((pedido) => (
              <div key={pedido.id} className="rounded-2xl border border-zinc-800 bg-zinc-900 p-4 flex flex-col gap-3">
                {/* Cabecera del pedido */}
                <div className="flex items-start gap-3">
                  <div className={`w-12 h-12 shrink-0 rounded-xl border flex items-center justify-center ${getColorFondo(pedido)}`}>
                    {getIconoTipo(pedido)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <h3 className="font-extrabold text-lg leading-tight truncate">{getTitulo(pedido)}</h3>
                    <p className="text-xs text-zinc-400 flex items-center gap-3 mt-0.5">
                      <span className="flex items-center gap-1 whitespace-nowrap"><Calendar className="w-3 h-3" />{formatearFecha(pedido.created_at)}</span>
                      <span className="flex items-center gap-1 whitespace-nowrap"><Clock className="w-3 h-3" />{formatearHora(pedido.created_at)}</span>
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-orange-500 text-zinc-950 px-3 py-1 text-xs font-extrabold">
                    {getNumeroPedido(pedido)}
                  </span>
                </div>

                {/* Cliente y dirección */}
                {(pedido.clientes || (pedido.es_domicilio && pedido.direccion_domicilio)) && (
                  <div className="space-y-1 text-sm">
                    {pedido.clientes && (
                      <p className="text-zinc-300">👤 <span className="font-semibold text-zinc-50">{pedido.clientes.nombre}</span></p>
                    )}
                    {pedido.es_domicilio && pedido.direccion_domicilio && (
                      <p className="text-orange-300">📍 {pedido.direccion_domicilio}</p>
                    )}
                  </div>
                )}

                {/* 🆕 Nota general del pedido */}
                {pedido.notas && (
                  <div className="rounded-xl border border-yellow-800 bg-yellow-950/40 px-3 py-2 text-sm text-yellow-200">
                    📝 <span className="font-semibold">Nota del pedido:</span> {pedido.notas}
                  </div>
                )}

                {/* Productos (sin precios) */}
                <div className="rounded-xl bg-zinc-950 border border-zinc-800 p-3 space-y-1.5 max-h-56 overflow-y-auto [scrollbar-width:thin] [scrollbar-color:#3f3f46_transparent]">
                  {pedido.detalle_pedidos.map((detalle) => (
                    <div key={detalle.id} className="text-sm">
                      <div className="flex items-start gap-2">
                        <span className="text-orange-400 font-extrabold">{detalle.cantidad}x</span>
                        <span className="flex-1 text-zinc-100">{detalle.productos.nombre}</span>
                      </div>
                      {detalle.detalle_pedido_sabores && detalle.detalle_pedido_sabores.length > 0 && (
                        <p className="text-xs text-purple-300 ml-6">
                          🍕 {detalle.detalle_pedido_sabores.map((ds) => ds.sabores?.nombre).filter(Boolean).join(' / ')}
                        </p>
                      )}
                      {detalle.porciones_elegidas && (
                        <p className="text-xs text-orange-300 ml-6">🔪 Cortar en {detalle.porciones_elegidas} porciones</p>
                      )}
                      {detalle.notas && <p className="text-xs text-zinc-400 italic ml-6">• {detalle.notas}</p>}
                    </div>
                  ))}
                </div>

                {/* Resumen (sin precios) */}
                <div className="flex flex-wrap gap-2 text-xs font-semibold">
                  <span className="rounded-lg bg-zinc-800 text-zinc-200 px-2.5 py-1.5">
                    📋 {pedido.detalle_pedidos.reduce((sum, d) => sum + d.cantidad, 0)} items
                  </span>
                  <span className="rounded-lg bg-zinc-800 text-zinc-200 px-2.5 py-1.5 capitalize">
                    {getIconoMedioPago(pedido.medio_pago)} {pedido.medio_pago}
                  </span>
                  {pedido.es_domicilio && (
                    <span className="rounded-lg bg-orange-950/60 border border-orange-900 text-orange-300 px-2.5 py-1.5">🏍️ Incluye domicilio</span>
                  )}
                </div>

                <button
                  onClick={() => abrirModalAgregarProductos(pedido)}
                  className="mt-auto h-12 rounded-xl bg-orange-500 text-zinc-950 font-extrabold flex items-center justify-center gap-2 active:scale-[0.98] transition"
                >
                  <Plus className="w-5 h-5" />
                  Agregar productos
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-16 rounded-2xl border border-zinc-800 bg-zinc-900">
            <div className="text-5xl mb-3">📊</div>
            <h3 className="text-lg font-bold mb-1">No hay ventas registradas</h3>
            <p className="text-zinc-400 text-sm">
              {busqueda 
                ? `No se encontraron resultados para "${busqueda}"` 
                : 'Las ventas que realices aparecerán aquí'}
            </p>
          </div>
        )}
      </div>

      {/* Modal Agregar Productos */}
      <Dialog open={modalAgregarOpen} onOpenChange={setModalAgregarOpen}>
        <DialogContent className="sm:max-w-[700px] max-h-[85vh] overflow-y-auto bg-zinc-900 text-zinc-50 border-zinc-700">
          <DialogHeader>
            <DialogTitle className="text-xl font-extrabold">
              Agregar productos al pedido {pedidoSeleccionado && getNumeroPedido(pedidoSeleccionado)}
            </DialogTitle>
          </DialogHeader>

          <div className="relative mb-2">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500 w-5 h-5" />
            <input
              placeholder="Buscar producto..."
              value={busquedaProductos}
              onChange={(e) => setBusquedaProductos(e.target.value)}
              className="w-full h-12 rounded-xl border border-zinc-700 bg-zinc-950 pl-10 pr-3 text-zinc-50 placeholder:text-zinc-500 outline-none focus:border-orange-500"
            />
          </div>

          <div className="space-y-4 max-h-[50vh] overflow-y-auto pr-1">
            {Object.keys(productosAgrupadosModal).length > 0 ? (
              Object.entries(productosAgrupadosModal).map(([catNombre, grupo]) => (
                <div key={catNombre}>
                  <h3 className="font-bold text-zinc-200 mb-2 flex items-center gap-2">
                    <span className="text-xl">{grupo.config.icono}</span>
                    {catNombre}
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {grupo.productos.map((producto) => {
                      const enCarrito = productosAdicionales.find(item => item.producto.id === producto.id);
                      return (
                        <button
                          key={producto.id}
                          onClick={() => agregarProductoConNotas(producto)}
                          className={`relative min-h-[90px] p-3 rounded-xl border bg-zinc-950 text-left flex flex-col justify-between gap-2 transition ${
                            enCarrito ? 'border-orange-500' : 'border-zinc-800 hover:border-zinc-600'
                          }`}
                        >
                          {enCarrito && (
                            <span className="absolute -top-2 -right-2 min-w-6 h-6 px-1.5 rounded-full bg-orange-500 text-zinc-950 text-xs font-extrabold flex items-center justify-center">
                              {enCarrito.cantidad}
                            </span>
                          )}
                          <span className="font-semibold text-sm leading-tight line-clamp-2">{producto.nombre}</span>
                          <span className="text-green-400 font-bold text-sm">${producto.precio.toLocaleString()}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            ) : (
              <div className="text-center py-8 text-zinc-500">
                <p>No se encontraron productos</p>
              </div>
            )}
          </div>

          {productosAdicionales.length > 0 && (
            <div className="mt-2 p-3 rounded-xl border border-zinc-800 bg-zinc-950">
              <h4 className="font-bold mb-2">Productos a agregar ({productosAdicionales.length})</h4>
              <div className="space-y-1.5 max-h-32 overflow-y-auto">
                {productosAdicionales.map((item) => (
                  <div key={item.producto.id} className="flex justify-between items-start text-sm">
                    <div className="flex-1">
                      <span className="font-extrabold text-orange-400">{item.cantidad}x</span>{' '}
                      <span>{item.producto.nombre}</span>
                      {item.notas && <p className="text-xs text-zinc-400 italic ml-6">• {item.notas}</p>}
                    </div>
                    <span className="font-bold text-green-400 ml-2">
                      ${(item.producto.precio * item.cantidad).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-2 pt-2 border-t border-zinc-800 flex justify-between items-center">
                <span className="font-bold">Total adicional</span>
                <span className="text-xl font-extrabold text-orange-400">
                  ${productosAdicionales.reduce((sum, item) => 
                    sum + (item.producto.precio * item.cantidad), 0
                  ).toLocaleString()}
                </span>
              </div>
            </div>
          )}

          <DialogFooter className="gap-2">
            <button
              onClick={() => {
                setModalAgregarOpen(false);
                setProductosAdicionales([]);
                setBusquedaProductos("");
              }}
              className="h-12 px-5 rounded-xl border border-zinc-700 bg-zinc-950 text-zinc-300 font-bold"
            >
              Cancelar
            </button>
            <button
              onClick={agregarProductosAlPedido}
              disabled={productosAdicionales.length === 0 || agregando}
              className="h-12 px-5 rounded-xl bg-orange-500 text-zinc-950 font-extrabold flex items-center justify-center gap-2 disabled:opacity-40"
            >
              {agregando ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Agregando...
                </>
              ) : (
                <>
                  <Plus className="w-4 h-4" />
                  Agregar al pedido ({productosAdicionales.length})
                </>
              )}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Notas Producto */}
      <Dialog open={modalNotasOpen} onOpenChange={setModalNotasOpen}>
        <DialogContent className="sm:max-w-[500px] bg-zinc-900 text-zinc-50 border-zinc-700">
          <DialogHeader>
            <DialogTitle className="text-xl font-extrabold">
              {productoSeleccionado?.nombre}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <label className="text-sm font-bold">Cantidad</label>
              <div className="flex items-center gap-1.5 w-fit bg-zinc-950 border border-zinc-700 rounded-2xl p-1">
                <button
                  onClick={() => setCantidadTemp(Math.max(1, cantidadTemp - 1))}
                  aria-label="Restar uno"
                  className="w-12 h-12 rounded-xl bg-zinc-800 flex items-center justify-center"
                >
                  <Minus className="w-5 h-5" />
                </button>
                <span className="w-10 text-center text-xl font-extrabold">{cantidadTemp}</span>
                <button
                  onClick={() => setCantidadTemp(cantidadTemp + 1)}
                  aria-label="Sumar uno"
                  className="w-12 h-12 rounded-xl bg-zinc-800 flex items-center justify-center"
                >
                  <Plus className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-bold flex items-center gap-2">
                <StickyNote className="w-4 h-4" />
                Notas especiales (opcional)
              </label>
              <textarea
                placeholder="Ej: Sin cebolla, sin queso, término medio..."
                value={notasTemp}
                onChange={(e) => setNotasTemp(e.target.value)}
                className="w-full min-h-[90px] rounded-xl border border-zinc-700 bg-zinc-950 p-3 text-zinc-50 placeholder:text-zinc-500 outline-none focus:border-orange-500 resize-none"
              />
            </div>

            <div className="flex justify-between items-center rounded-xl bg-zinc-950 border border-zinc-800 p-3">
              <span className="text-zinc-400">Subtotal</span>
              <span className="text-xl font-extrabold text-green-400">
                ${((productoSeleccionado?.precio || 0) * cantidadTemp).toLocaleString()}
              </span>
            </div>
          </div>

          <DialogFooter className="gap-2">
            <button onClick={() => setModalNotasOpen(false)} className="h-12 px-5 rounded-xl border border-zinc-700 bg-zinc-950 text-zinc-300 font-bold">
              Cancelar
            </button>
            <button onClick={confirmarProductoConNotas} className="h-12 px-5 rounded-xl bg-orange-500 text-zinc-950 font-extrabold">
              Agregar
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Toaster position="top-center" richColors />
    </div>
  );
}
const mongoose = require('mongoose');
const Sale = require('../models/Sale');
const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
const generateTicketNumber = require('../utils/generateTicketNumber');

// @desc    Obtener todas las ventas
// @route   GET /api/sales
// @access  Private
const getSales = async (req, res) => {
  try {
    const { startDate, endDate, empleado, metodoPago } = req.query;
    let query = {};

    if (startDate || endDate) {
      query.fecha = {};
      if (startDate) {
        // Si viene solo fecha YYYY-MM-DD, ajustamos al inicio del día en Arg (03:00 UTC)
        const s = new Date(startDate);
        if (startDate.length <= 10) s.setUTCHours(3, 0, 0, 0); 
        query.fecha.$gte = s;
      }
      if (endDate) {
        // Si viene solo fecha, ajustamos al fin del día en Arg (02:59:59 del día siguiente UTC)
        const e = new Date(endDate);
        if (endDate.length <= 10) e.setUTCHours(26, 59, 59, 999); // 23+3 = 26
        query.fecha.$lte = e;
      }
    }

    if (empleado) query.empleado = empleado;
    if (metodoPago) query.metodoPago = metodoPago;

    const sales = await Sale.find(query)
      .populate('empleado', 'nombre')
      .populate('items.producto', 'nombre sku')
      .sort({ fecha: -1 });
      
    res.json(sales);
  } catch (error) {
    res.status(500).json({ message: 'Error al obtener ventas' });
  }
};

// Escapa caracteres especiales para búsquedas con regex
const escapeRegex = (value = '') => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Construye el filtro compartido por el historial y la exportación
const buildSalesMatch = ({ startDate, endDate, estado, metodoPago, q } = {}) => {
  const match = {};

  if (startDate || endDate) {
    match.fecha = {};
    if (startDate) {
      const s = new Date(startDate);
      if (String(startDate).length <= 10) s.setUTCHours(3, 0, 0, 0);
      match.fecha.$gte = s;
    }
    if (endDate) {
      const e = new Date(endDate);
      if (String(endDate).length <= 10) e.setUTCHours(26, 59, 59, 999);
      match.fecha.$lte = e;
    }
  }

  if (estado && ['completada', 'anulada'].includes(estado)) match.estado = estado;
  if (metodoPago && ['efectivo', 'tarjeta', 'transferencia'].includes(metodoPago)) {
    match.metodoPago = metodoPago;
  }
  if (q && q.trim()) {
    match.numeroTicket = { $regex: escapeRegex(q.trim()), $options: 'i' };
  }

  return match;
};

// @desc    Historial paginado de ventas con resumen del período
// @route   GET /api/sales/history
// @access  Private
const getSalesHistory = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(5, parseInt(req.query.limit, 10) || 25));
    const match = buildSalesMatch(req.query);

    const skip = (page - 1) * limit;

    const [result] = await Sale.aggregate([
      { $match: match },
      { $sort: { fecha: -1, _id: -1 } },
      {
        $facet: {
          sales: [
            { $skip: skip },
            { $limit: limit },
            {
              $project: {
                numeroTicket: 1,
                fecha: 1,
                empleado: 1,
                subtotal: 1,
                descuento: 1,
                totalFinal: 1,
                metodoPago: 1,
                estado: 1,
                montoPagado: 1,
                vuelto: 1,
                notas: 1,
                itemsCount: { $size: '$items' }
              }
            },
            {
              $lookup: {
                from: 'users',
                localField: 'empleado',
                foreignField: '_id',
                as: 'empleadoData'
              }
            },
            {
              $project: {
                numeroTicket: 1,
                fecha: 1,
                subtotal: 1,
                descuento: 1,
                totalFinal: 1,
                metodoPago: 1,
                estado: 1,
                montoPagado: 1,
                vuelto: 1,
                notas: 1,
                itemsCount: 1,
                empleado: {
                  $ifNull: [{ $arrayElemAt: ['$empleadoData.nombre', 0] }, 'Desconocido']
                }
              }
            }
          ],
          meta: [
            {
              $group: {
                _id: null,
                total: { $sum: 1 },
                totalFacturado: {
                  $sum: {
                    $cond: [{ $eq: ['$estado', 'completada'] }, '$totalFinal', 0]
                  }
                },
                anuladas: {
                  $sum: { $cond: [{ $eq: ['$estado', 'anulada'] }, 1, 0] }
                }
              }
            }
          ]
        }
      }
    ]);

    const meta = result?.meta?.[0] || { total: 0, totalFacturado: 0, anuladas: 0 };
    const completadas = meta.total - meta.anuladas;

    res.json({
      sales: result?.sales || [],
      pagination: {
        page,
        limit,
        total: meta.total,
        pages: Math.max(1, Math.ceil(meta.total / limit))
      },
      summary: {
        totalVentas: meta.total,
        completadas,
        anuladas: meta.anuladas,
        totalFacturado: meta.totalFacturado,
        ticketPromedio: completadas > 0 ? meta.totalFacturado / completadas : 0
      }
    });
  } catch (error) {
    res.status(500).json({ message: 'Error al obtener el historial de ventas' });
  }
};

// @desc    Exportar todas las ventas filtradas (sin paginar)
// @route   GET /api/sales/export
// @access  Private
const exportSales = async (req, res) => {
  try {
    const match = buildSalesMatch(req.query);

    const sales = await Sale.aggregate([
      { $match: match },
      { $sort: { fecha: -1, _id: -1 } },
      {
        $project: {
          numeroTicket: 1,
          fecha: 1,
          empleado: 1,
          subtotal: 1,
          descuento: 1,
          totalFinal: 1,
          metodoPago: 1,
          estado: 1,
          itemsCount: { $size: '$items' }
        }
      },
      {
        $lookup: {
          from: 'users',
          localField: 'empleado',
          foreignField: '_id',
          as: 'empleadoData'
        }
      },
      {
        $project: {
          numeroTicket: 1,
          fecha: 1,
          subtotal: 1,
          descuento: 1,
          totalFinal: 1,
          metodoPago: 1,
          estado: 1,
          itemsCount: 1,
          empleado: { $ifNull: [{ $arrayElemAt: ['$empleadoData.nombre', 0] }, 'Desconocido'] }
        }
      }
    ]);

    res.json(sales);
  } catch (error) {
    res.status(500).json({ message: 'Error al exportar las ventas' });
  }
};

// @desc    Obtener venta por ID
// @route   GET /api/sales/:id
// @access  Private
const getSaleById = async (req, res) => {
  try {
    const sale = await Sale.findById(req.params.id)
      .populate('empleado', 'nombre')
      .populate('items.producto', 'nombre sku');

    if (sale) {
      res.json(sale);
    } else {
      res.status(404).json({ message: 'Venta no encontrada' });
    }
  } catch (error) {
    res.status(500).json({ message: 'Error al obtener la venta' });
  }
};

// @desc    Crear venta nueva transaccionalmente
// @route   POST /api/sales
// @access  Private
const createSale = async (req, res) => {
  try {
    const { items, descuento, metodoPago, montoPagado } = req.body;

    if (!items || items.length === 0) {
      return res.status(400).json({ message: 'No hay productos en la venta' });
    }

    let subtotal = 0;
    const saleItems = [];
    const stockMovements = [];
    const productsToUpdate = [];

    // Validar stock y preparar items
    for (const item of items) {
      const product = await Product.findById(item.producto);
      
      if (!product) {
        throw new Error(`Producto no encontrado: ${item.producto}`);
      }
      
      let itemSubtotal = 0;
      let stockDeduction = 0;
      let precioVentaHisto = product.precioVenta;
      let kilosVendidosCalculados = item.kilosVendidos || 0;

      if (product.esGenerico) {
         if (item.precioUnitario === undefined || item.precioUnitario < 0) {
            throw new Error(`Debe proporcionar un precio para el producto genérico: ${product.nombre}`);
         }
         precioVentaHisto = item.precioUnitario;
         itemSubtotal = precioVentaHisto * item.cantidad;
         stockDeduction = item.cantidad;
      } else if (item.esVentaSuelta && product.esBolsaAlimento) {
         if (!product.kilosPorBolsa || product.kilosPorBolsa <= 0) {
            throw new Error(`El producto ${product.nombre} no tiene kilos configurados para venta suelta`);
         }
         if (item.subtotal !== undefined) {
             itemSubtotal = item.subtotal;
             precioVentaHisto = item.subtotal; // Subtotal es el unitario para esta linea en este caso
             
             if (item.kilosVendidos === undefined) {
                 // Si solo mandaron dinero (subtotal), calculamos kilos
                 const margenSuelto = product.margenSuelto || 42;
                 const pricePerKg = (product.precioVenta / product.kilosPorBolsa) * (1 + (margenSuelto/100));
                 kilosVendidosCalculados = itemSubtotal / pricePerKg;
             }
         } else {
             // Si solo mandaron cantidad (como kilos), este bloque no se usaría porque el front manda subtotal
             throw new Error(`Debe mandar el subtotal cobrado para venta suelta de: ${product.nombre}`);
         }
         // La venta suelta NO descuenta stock del producto de bolsa, según requerimiento del usuario.
         // El usuario maneja el stock de bolsas abiertas de forma externa o solo le interesa el stock de bolsas cerradas.
         stockDeduction = 0;
      } else {
         itemSubtotal = product.precioVenta * item.cantidad;
         stockDeduction = item.cantidad;
      }

      const availableStock = product.stock || 0;
      // Convert to fixed for comparison to avoid floating point issues (e.g. 0.3 - 0.1 > 0.2)
      if (availableStock < stockDeduction - 0.0001) {
        throw new Error(`Stock insuficiente para el producto: ${product.nombre}. Solicitado: ${stockDeduction.toFixed(2)}, Disponible: ${availableStock.toFixed(2)}`);
      }

      subtotal += itemSubtotal;

      // Calcular costo proporcional para ventas sueltas
      let precioCompraHisto = product.precioCompra;
      if (item.esVentaSuelta && product.esBolsaAlimento && product.kilosPorBolsa > 0) {
         precioCompraHisto = (product.precioCompra / product.kilosPorBolsa) * kilosVendidosCalculados;
      }

      saleItems.push({
        producto: product._id,
        cantidad: item.cantidad,
        precioVentaHisto: precioVentaHisto,
        precioCompraHisto: precioCompraHisto,
        subtotal: itemSubtotal,
        esVentaSuelta: item.esVentaSuelta || false,
        kilosVendidos: kilosVendidosCalculados
      });

      // Preparar mov. stock solo si hay algo que descontar
      if (stockDeduction > 0) {
        stockMovements.push({
          producto: product._id,
          tipo: 'venta',
          cantidad: stockDeduction,
          stockAnterior: product.stock,
          stockNuevo: product.stock - stockDeduction,
          motivo: 'Venta completada',
          usuario: req.user._id
        });

        // Preparar actualización producto
        productsToUpdate.push({
          updateOne: {
            filter: { _id: product._id },
            update: { $inc: { stock: -stockDeduction } }
          }
        });
      }
    }

    const discountAmount = descuento ? (subtotal * (descuento / 100)) : 0;
    const totalFinal = subtotal - discountAmount;
    const vuelto = montoPagado - totalFinal;

    if (vuelto < -0.01) {
        throw new Error('El monto pagado es menor al total de la venta');
    }

    let createdSale;

    // Reintentamos si dos ventas simultáneas generan el mismo número de ticket
    for (let attempt = 0; attempt < 5 && !createdSale; attempt++) {
      try {
        const sale = new Sale({
          numeroTicket: await generateTicketNumber(),
          empleado: req.user._id,
          items: saleItems,
          subtotal,
          descuento: descuento || 0,
          totalFinal,
          metodoPago,
          montoPagado,
          vuelto: vuelto < 0 ? 0 : vuelto,
          estado: 'completada'
        });

        createdSale = await sale.save();
      } catch (error) {
        if (error.code !== 11000 || attempt === 4) throw error;
      }
    }

    // Modificar los motivos de stock para incluir el nro de ticket
    stockMovements.forEach(sm => sm.motivo = `Venta ${createdSale.numeroTicket}`);

    await StockMovement.insertMany(stockMovements);
    await Product.bulkWrite(productsToUpdate);

    res.status(201).json(createdSale);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
};

// @desc    Anular venta (reponer stock)
// @route   PATCH /api/sales/:id/anular
// @access  Private/Admin
const cancelSale = async (req, res) => {
  try {
    const sale = await Sale.findById(req.params.id);

    if (!sale) {
      throw new Error('Venta no encontrada');
    }

    if (sale.estado === 'anulada') {
      throw new Error('La venta ya está anulada');
    }

    const stockMovements = [];
    const productsToUpdate = [];

    // Revertir inventario
    for (const item of sale.items) {
      const product = await Product.findById(item.producto);
      
      if (product) {
        let stockRestored = item.cantidad;
        if (item.esVentaSuelta && product.esBolsaAlimento && product.kilosPorBolsa) {
             stockRestored = (item.kilosVendidos || 0) / product.kilosPorBolsa;
        }

        stockMovements.push({
          producto: product._id,
          tipo: 'ajuste', // O 'entrada' pero ajuste por anulación es mejor
          cantidad: stockRestored,
          stockAnterior: product.stock,
          stockNuevo: product.stock + stockRestored,
          motivo: `Anulación de ticket ${sale.numeroTicket}`,
          usuario: req.user._id
        });

        productsToUpdate.push({
          updateOne: {
            filter: { _id: product._id },
            update: { $inc: { stock: stockRestored } }
          }
        });
      }
    }

    sale.estado = 'anulada';
    await sale.save();

    if (stockMovements.length > 0) {
      await StockMovement.insertMany(stockMovements);
      await Product.bulkWrite(productsToUpdate);
    }

    res.json({ message: 'Venta anulada exitosamente', sale });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
};

module.exports = {
  getSales,
  getSalesHistory,
  exportSales,
  getSaleById,
  createSale,
  cancelSale
};

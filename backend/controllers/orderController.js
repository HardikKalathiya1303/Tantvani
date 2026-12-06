const crypto = require('crypto');
const mongoose = require('mongoose');
const Razorpay = require('razorpay');
const Order = require('../models/Order');
const Product = require('../models/Product');
const shiprocket = require('../services/shiprocket');

exports.createOrder = async (req, res) => {
  const { orderItems, shippingAddress, paymentMethod } = req.body;
  if (!orderItems?.length) return res.status(400).json({ success: false, message: 'No order items' });

  let itemsPrice = 0;
  for (const item of orderItems) {
    const product = await Product.findById(item.product);
    if (!product) return res.status(404).json({ success: false, message: `Product ${item.product} not found` });
    if (product.stock < item.quantity) return res.status(400).json({ success: false, message: `Insufficient stock for ${product.name}` });
    item.price = product.discountPrice || product.price;
    item.name = product.name;
    item.image = product.images[0]?.url || '';
    itemsPrice += item.price * item.quantity;
  }

  const shippingPrice = itemsPrice >= 2000 ? 0 : 99;
  const taxPrice = Math.round(itemsPrice * 0.05);
  const totalPrice = itemsPrice + shippingPrice + taxPrice;

  const order = await Order.create({
    user: req.user._id,
    orderItems,
    shippingAddress,
    paymentMethod,
    itemsPrice,
    shippingPrice,
    taxPrice,
    totalPrice,
  });

  for (const item of orderItems) {
    await Product.findByIdAndUpdate(item.product, {
      $inc: { stock: -item.quantity, soldCount: item.quantity },
    });
  }

  res.status(201).json({ success: true, order });
};

exports.getMyOrders = async (req, res) => {
  const orders = await Order.find({ user: req.user._id }).sort('-createdAt').populate('orderItems.product', 'name images');
  res.json({ success: true, orders });
};

exports.getOrder = async (req, res) => {
  const order = await Order.findById(req.params.id).populate('user', 'name email').populate('orderItems.product', 'name images');
  if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
  if (order.user._id.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Not authorized' });
  }
  res.json({ success: true, order });
};

exports.updateOrderToPaid = async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
  order.isPaid = true;
  order.paidAt = Date.now();
  order.paymentResult = req.body;
  order.orderStatus = 'confirmed';
  await order.save();
  res.json({ success: true, order });
};

exports.getAllOrders = async (req, res) => {
  const { page = 1, limit = 20, status, search, paymentMethod, isPaid, dateRange, sort, fulfillmentMethod } = req.query;
  const query = {};

  if (status && status !== 'all') query.orderStatus = status;
  if (paymentMethod && paymentMethod !== 'all') query.paymentMethod = paymentMethod;
  if (fulfillmentMethod && fulfillmentMethod !== 'all') query.fulfillmentMethod = fulfillmentMethod;
  if (isPaid !== undefined && isPaid !== '' && isPaid !== 'all') {
    query.isPaid = isPaid === 'true';
  }

  // Date range filter
  if (dateRange && dateRange !== 'all') {
    const now = new Date();
    if (dateRange === 'today') {
      const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      query.createdAt = { $gte: startOfDay };
    } else if (dateRange === 'week') {
      const pastWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      query.createdAt = { $gte: pastWeek };
    } else if (dateRange === 'month') {
      const pastMonth = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      query.createdAt = { $gte: pastMonth };
    }
  }

  // Search filter
  if (search && search.trim()) {
    const s = search.trim();
    const userMatches = await mongoose.model('User').find({
      $or: [
        { name: { $regex: s, $options: 'i' } },
        { email: { $regex: s, $options: 'i' } },
        { phone: { $regex: s, $options: 'i' } },
      ],
    }).select('_id');
    const userIds = userMatches.map(u => u._id);

    const searchConditions = [
      { 'shippingAddress.name': { $regex: s, $options: 'i' } },
      { 'shippingAddress.phone': { $regex: s, $options: 'i' } },
      { 'shippingAddress.city': { $regex: s, $options: 'i' } },
      { 'shippingAddress.pincode': { $regex: s, $options: 'i' } },
      ...(userIds.length > 0 ? [{ user: { $in: userIds } }] : []),
    ];

    if (mongoose.Types.ObjectId.isValid(s) && s.length === 24) {
      searchConditions.push({ _id: s });
    }

    query.$or = searchConditions;
  }

  let sortObj = { createdAt: -1 };
  if (sort === 'oldest') sortObj = { createdAt: 1 };
  else if (sort === 'amount_high') sortObj = { totalPrice: -1 };
  else if (sort === 'amount_low') sortObj = { totalPrice: 1 };

  const total = await Order.countDocuments(query);
  const pages = Math.ceil(total / Number(limit)) || 1;
  const orders = await Order.find(query)
    .populate('user', 'name email phone')
    .sort(sortObj)
    .limit(Number(limit))
    .skip((Number(page) - 1) * Number(limit));

  res.json({ success: true, orders, total, pages, page: Number(page) });
};


exports.updateOrderStatus = async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

  order.orderStatus = req.body.status;
  if (req.body.trackingNumber) order.trackingNumber = req.body.trackingNumber;
  if (req.body.status === 'delivered') {
    order.isDelivered = true;
    order.deliveredAt = Date.now();
  }
  await order.save();

  res.json({ success: true, order });
};

// Admin clicks "Send to Shiprocket" — explicitly pushes this one order to Shiprocket
exports.shipViaShiprocket = async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

  if (order.fulfillmentMethod === 'shiprocket' && order.shiprocketOrderId) {
    return res.status(400).json({ success: false, message: 'Order already sent to Shiprocket' });
  }
  if (['cancelled', 'returned'].includes(order.orderStatus)) {
    return res.status(400).json({ success: false, message: `Cannot ship a ${order.orderStatus} order` });
  }
  if (!process.env.SHIPROCKET_EMAIL || !process.env.SHIPROCKET_PASSWORD) {
    return res.status(500).json({ success: false, message: 'Shiprocket credentials not configured on server' });
  }

  try {
    const srData = await shiprocket.createShiprocketOrder(order);
    if (!srData.order_id) {
      return res.status(502).json({ success: false, message: 'Shiprocket did not return an order id' });
    }

    order.shiprocketOrderId = String(srData.order_id);
    order.fulfillmentMethod = 'shiprocket';
    if (['pending', 'confirmed'].includes(order.orderStatus)) {
      order.orderStatus = 'processing';
    }

    if (srData.shipment_id) {
      order.shiprocketShipmentId = String(srData.shipment_id);
      try {
        const awbData = await shiprocket.generateAWB(srData.shipment_id);
        const awb = awbData?.response?.data?.awb_code;
        const courier = awbData?.response?.data?.courier_name;
        if (awb) {
          order.awbCode = awb;
          order.trackingNumber = awb;
        }
        if (courier) order.courierName = courier;
        await shiprocket.requestPickup(srData.shipment_id);
      } catch (awbErr) {
        console.error('Shiprocket AWB/pickup error:', awbErr.response?.data || awbErr.message);
      }
    }

    await order.save();
    res.json({ success: true, message: 'Order sent to Shiprocket', order });
  } catch (srErr) {
    console.error('Shiprocket order creation error:', srErr.response?.data || srErr.message);
    res.status(502).json({
      success: false,
      message: srErr.response?.data?.message || 'Failed to create Shiprocket order',
    });
  }
};

// Admin clicks "Manual" — just records that this order is being fulfilled outside Shiprocket
exports.markManualFulfillment = async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

  if (order.fulfillmentMethod === 'shiprocket') {
    return res.status(400).json({ success: false, message: 'Order already sent to Shiprocket, cannot switch to manual' });
  }

  order.fulfillmentMethod = 'manual';
  if (req.body.trackingNumber) order.trackingNumber = req.body.trackingNumber;
  if (req.body.courierName) order.courierName = req.body.courierName;
  await order.save();

  res.json({ success: true, message: 'Order marked for manual fulfillment', order });
};

// Shiprocket pushes shipment status updates here — instant status sync, no polling needed
exports.shiprocketWebhook = async (req, res) => {
  const incomingToken = req.headers['x-api-key'] || req.headers['x-webhook-token'];
  if (!process.env.SHIPROCKET_WEBHOOK_SECRET || incomingToken !== process.env.SHIPROCKET_WEBHOOK_SECRET) {
    return res.status(401).json({ success: false, message: 'Invalid webhook token' });
  }

  const payload = req.body || {};
  const shiprocketOrderId = payload.order_id ? String(payload.order_id) : null;
  const awb = payload.awb || payload.awb_code;
  const rawStatus = payload.current_status || payload.shipment_status || payload.status;

  // Always ack with 200 for anything we can't match (Shiprocket's own "Test Webhook"
  // button sends a sample/dummy order_id and treats any non-2xx as "endpoint unreachable").
  // Only an auth failure above should ever return non-2xx.
  if (!shiprocketOrderId && !awb) {
    return res.json({ success: true, ignored: true, message: 'Missing order_id/awb in payload' });
  }

  const order = shiprocketOrderId
    ? await Order.findOne({ shiprocketOrderId })
    : await Order.findOne({ awbCode: awb });

  if (!order) {
    return res.json({ success: true, ignored: true, message: 'No matching order for this shipment' });
  }

  const mappedStatus = shiprocket.mapOrderStatus(rawStatus);
  if (mappedStatus && !['cancelled', 'returned'].includes(order.orderStatus)) {
    order.orderStatus = mappedStatus;
    if (mappedStatus === 'delivered' && !order.isDelivered) {
      order.isDelivered = true;
      order.deliveredAt = new Date();
    }
  }
  if (rawStatus) order.shiprocketStatus = rawStatus;
  if (awb && !order.awbCode) order.awbCode = awb;
  if (payload.courier_name) order.courierName = payload.courier_name;

  order.shipmentEvents.push({
    status: rawStatus,
    description: payload.status_detail || payload.scan_detail || '',
    location: payload.location || payload.current_location || '',
    occurredAt: new Date(),
    raw: payload,
  });

  await order.save();
  res.json({ success: true });
};

exports.trackOrder = async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

  if (order.user.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Not authorized' });
  }

  if (!order.awbCode) {
    return res.json({ success: true, tracking: null, message: 'Shipment not yet dispatched' });
  }

  try {
    const trackData = await shiprocket.trackShipment(order.awbCode);
    res.json({ success: true, tracking: trackData, awbCode: order.awbCode, courierName: order.courierName });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Tracking unavailable', error: err.message });
  }
};

exports.createRazorpayOrder = async (req, res) => {
  const { amount } = req.body;
  if (!amount || amount < 1) {
    return res.status(400).json({ success: false, message: 'Invalid amount' });
  }

  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  if (!keyId || !keySecret || keyId === 'rzp_test_placeholder') {
    return res.status(500).json({
      success: false,
      message: 'Razorpay keys not configured. Please set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in backend .env',
    });
  }

  const instance = new Razorpay({ key_id: keyId, key_secret: keySecret });
  const razorpayOrder = await instance.orders.create({
    amount: Math.round(amount * 100), // paise
    currency: 'INR',
    receipt: `tantvani_${Date.now()}`.slice(0, 40),
  });

  res.json({
    success: true,
    razorpayOrderId: razorpayOrder.id,
    amount: razorpayOrder.amount,
    currency: razorpayOrder.currency,
    keyId: keyId,
  });
};

exports.verifyAndCreateOrder = async (req, res) => {
  const {
    razorpay_order_id,
    razorpay_payment_id,
    razorpay_signature,
    orderItems,
    shippingAddress,
    paymentMethod,
    itemsPrice,
    shippingPrice,
    taxPrice,
    totalPrice,
  } = req.body;

  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  if (!keySecret) {
    return res.status(500).json({ success: false, message: 'Razorpay secret not configured on server' });
  }

  const sign = `${razorpay_order_id}|${razorpay_payment_id}`;
  const expectedSign = crypto
    .createHmac('sha256', keySecret)
    .update(sign)
    .digest('hex');

  if (expectedSign !== razorpay_signature) {
    return res.status(400).json({ success: false, message: 'Payment verification failed' });
  }

  const order = await Order.create({
    user: req.user._id,
    orderItems,
    shippingAddress,
    paymentMethod,
    itemsPrice,
    shippingPrice,
    taxPrice,
    totalPrice,
    isPaid: true,
    paidAt: Date.now(),
    orderStatus: 'confirmed',
    paymentResult: {
      id: razorpay_payment_id,
      status: 'completed',
      updateTime: new Date().toISOString(),
    },
  });

  for (const item of orderItems) {
    await Product.findByIdAndUpdate(item.product, {
      $inc: { stock: -item.quantity, soldCount: item.quantity },
    });
  }

  res.status(201).json({ success: true, order });
};

exports.getDashboardStats = async (req, res) => {
  const totalOrders = await Order.countDocuments();
  const pendingOrders = await Order.countDocuments({ orderStatus: 'pending' });
  const totalRevenueResult = await Order.aggregate([
    { $match: { isPaid: true } },
    { $group: { _id: null, total: { $sum: '$totalPrice' } } },
  ]);
  const totalRevenue = totalRevenueResult[0]?.total || 0;
  const recentOrders = await Order.find().sort('-createdAt').limit(5).populate('user', 'name email');
  res.json({ success: true, totalOrders, pendingOrders, totalRevenue, recentOrders });
};

exports.cancelOrder = async (req, res) => {
  const { reason } = req.body || {};
  const order = await Order.findById(req.params.id);
  if (!order) {
    return res.status(404).json({ success: false, message: 'Order not found' });
  }

  // Authorization check (user can only cancel their own order, or admin)
  const isOwner = order.user.toString() === req.user._id.toString();
  const isAdmin = req.user.role === 'admin';
  if (!isOwner && !isAdmin) {
    return res.status(403).json({ success: false, message: 'Not authorized to cancel this order' });
  }

  // Check if order is already cancelled
  if (order.orderStatus === 'cancelled') {
    return res.status(400).json({ success: false, message: 'Order is already cancelled' });
  }

  // Check if order is already shipped or delivered
  if (['shipped', 'delivered', 'returned'].includes(order.orderStatus)) {
    return res.status(400).json({
      success: false,
      message: `Cannot cancel order. It is already ${order.orderStatus}.`,
    });
  }

  // 12-hour limit check:
  // After order placement, user can only cancel within 12 hours.
  const orderCreatedAt = new Date(order.createdAt).getTime();
  const now = Date.now();
  const elapsedMilliseconds = now - orderCreatedAt;
  const TWELVE_HOURS_MS = 12 * 60 * 60 * 1000;

  if (!isAdmin && elapsedMilliseconds > TWELVE_HOURS_MS) {
    const hoursPast = Math.floor(elapsedMilliseconds / (60 * 60 * 1000));
    return res.status(400).json({
      success: false,
      message: `Cancellation window has expired. Orders can only be cancelled within 12 hours of placement (${hoursPast} hours have passed).`,
    });
  }

  // Restore inventory (product stock)
  if (order.orderItems?.length) {
    for (const item of order.orderItems) {
      if (item.product) {
        await Product.findByIdAndUpdate(item.product, {
          $inc: { stock: item.quantity, soldCount: -item.quantity },
        });
      }
    }
  }

  // Process Razorpay refund if paid online
  let refundSuccess = false;
  if (order.isPaid && order.paymentResult?.id && process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
    try {
      const instance = new Razorpay({
        key_id: process.env.RAZORPAY_KEY_ID,
        key_secret: process.env.RAZORPAY_KEY_SECRET,
      });
      const refund = await instance.payments.refund(order.paymentResult.id, {
        amount: Math.round(order.totalPrice * 100),
        notes: {
          orderId: order._id.toString(),
          reason: reason || 'Customer cancelled within 12 hours window',
        },
      });
      refundSuccess = true;
      order.refundStatus = 'processed';
      order.refundId = refund.id;
    } catch (err) {
      console.error('Razorpay refund error:', err.message);
      order.refundStatus = 'pending';
    }
  } else if (order.isPaid) {
    order.refundStatus = 'pending';
  } else {
    order.refundStatus = 'not_applicable';
  }

  order.orderStatus = 'cancelled';
  order.cancelledAt = new Date();
  order.cancellationReason = reason || 'Customer requested cancellation';
  await order.save();

  res.json({
    success: true,
    message: refundSuccess
      ? 'Order cancelled and refund initiated successfully to your original payment method.'
      : 'Order cancelled successfully.',
    order,
  });
};


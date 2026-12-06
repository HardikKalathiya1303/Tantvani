const express = require('express');
const router = express.Router();
const { protect, adminOnly } = require('../middleware/auth');
const {
  createOrder, getMyOrders, getOrder, updateOrderToPaid,
  getAllOrders, updateOrderStatus, getDashboardStats,
  createRazorpayOrder, verifyAndCreateOrder, cancelOrder, trackOrder,
  shipViaShiprocket, markManualFulfillment, shiprocketWebhook,
} = require('../controllers/orderController');

// Courier calls this directly — no user auth, verified via SHIPROCKET_WEBHOOK_SECRET instead.
// Path deliberately avoids "shiprocket"/"kartrocket"/"sr"/"kr" — Shiprocket rejects webhook
// URLs containing those strings.
router.post('/courier-tracking-update', shiprocketWebhook);

router.post('/', protect, createOrder);
router.post('/create-razorpay-order', protect, createRazorpayOrder);
router.post('/verify-payment', protect, verifyAndCreateOrder);
router.get('/my-orders', protect, getMyOrders);
router.get('/admin/all', protect, adminOnly, getAllOrders);
router.get('/admin/stats', protect, adminOnly, getDashboardStats);
router.get('/:id/track', protect, trackOrder);
router.get('/:id', protect, getOrder);
router.put('/:id/cancel', protect, cancelOrder);
router.put('/:id/pay', protect, updateOrderToPaid);
router.put('/:id/status', protect, adminOnly, updateOrderStatus);
router.post('/:id/ship-via-shiprocket', protect, adminOnly, shipViaShiprocket);
router.post('/:id/mark-manual', protect, adminOnly, markManualFulfillment);

module.exports = router;

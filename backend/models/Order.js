const mongoose = require('mongoose');

const orderItemSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  name: { type: String, required: true },
  image: { type: String },
  price: { type: Number, required: true },
  quantity: { type: Number, required: true, min: 1 },
});

const orderSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  orderItems: [orderItemSchema],
  shippingAddress: {
    name: { type: String, required: true },
    phone: { type: String, required: true },
    alternatePhone: { type: String },
    email: { type: String },
    houseNo: { type: String },
    street: { type: String, required: true },
    landmark: { type: String },
    city: { type: String, required: true },
    state: { type: String, required: true },
    pincode: { type: String, required: true },
    country: { type: String, default: 'India' },
    addressType: { type: String, default: 'Home' },
  },
  paymentMethod: { type: String, enum: ['card', 'upi', 'cod', 'netbanking'], required: true },
  paymentResult: {
    id: String,
    status: String,
    updateTime: String,
    email: String,
  },
  itemsPrice: { type: Number, required: true },
  shippingPrice: { type: Number, default: 0 },
  taxPrice: { type: Number, default: 0 },
  totalPrice: { type: Number, required: true },
  orderStatus: {
    type: String,
    enum: ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'returned'],
    default: 'pending',
  },
  isPaid: { type: Boolean, default: false },
  paidAt: Date,
  isDelivered: { type: Boolean, default: false },
  deliveredAt: Date,
  trackingNumber: String,
  fulfillmentMethod: {
    type: String,
    enum: ['pending', 'shiprocket', 'manual'],
    default: 'pending',
  },
  shiprocketOrderId: String,
  shiprocketShipmentId: String,
  shiprocketStatus: String,
  awbCode: String,
  courierName: String,
  shipmentEvents: [{
    status: String,
    description: String,
    location: String,
    occurredAt: { type: Date, default: Date.now },
    raw: mongoose.Schema.Types.Mixed,
  }],
  cancelledAt: Date,
  cancellationReason: String,
  refundStatus: {
    type: String,
    enum: ['not_applicable', 'pending', 'processed', 'failed'],
    default: 'not_applicable',
  },
  refundId: String,
  notes: String,
}, { timestamps: true });

module.exports = mongoose.model('Order', orderSchema);

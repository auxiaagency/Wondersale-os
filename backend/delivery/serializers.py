from rest_framework import serializers

from delivery.models import (
    DeliveryAuditLog,
    DeliveryShipment,
    DeliveryTrackingEvent,
    PickupWarehouse,
)


class PickupWarehouseSerializer(serializers.ModelSerializer):
    store_name = serializers.CharField(source='store.name', read_only=True)
    store_gst_number = serializers.CharField(source='store.gst_number', read_only=True)

    class Meta:
        model = PickupWarehouse
        fields = [
            'id',
            'store',
            'store_name',
            'store_gst_number',
            'nimbus_warehouse_name',
            'contact_name',
            'contact_phone',
            'pickup_address',
            'pickup_city',
            'pickup_state',
            'pickup_pincode',
            'rto_address',
            'rto_city',
            'rto_state',
            'rto_pincode',
            'default_tare_grams',
            'default_length_cm',
            'default_breadth_cm',
            'default_height_cm',
            'is_default_online_hub',
            'is_active',
            'updated_at',
        ]
        read_only_fields = ['id', 'store', 'store_name', 'store_gst_number', 'updated_at']


class DeliveryTrackingEventSerializer(serializers.ModelSerializer):
    class Meta:
        model = DeliveryTrackingEvent
        fields = [
            'id',
            'source',
            'status_code',
            'status_label',
            'location',
            'remarks',
            'event_time',
            'created_at',
        ]


class DeliveryAuditLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = DeliveryAuditLog
        fields = [
            'id',
            'action',
            'actor_staff_id',
            'actor_name',
            'actor_role',
            'ip_address',
            'notes',
            'metadata',
            'created_at',
        ]


class DeliveryShipmentSummarySerializer(serializers.ModelSerializer):
    """Compact embedded shipment summary used inside WebsiteOrderSerializer."""
    can_print_receipt = serializers.BooleanField(read_only=True)
    is_approved = serializers.BooleanField(read_only=True)
    is_booked_with_courier = serializers.BooleanField(read_only=True)
    customer_visible_state = serializers.SerializerMethodField()
    warehouse_name = serializers.CharField(source='warehouse.nimbus_warehouse_name', read_only=True)

    class Meta:
        model = DeliveryShipment
        fields = [
            'id',
            'receipt_number',
            'approval_status',
            'approved_by_name',
            'approved_by_staff_id',
            'approved_at',
            'rejection_reason',
            'delivery_status',
            'provider_mode',
            'warehouse',
            'warehouse_name',
            'package_weight_grams',
            'package_length_cm',
            'package_breadth_cm',
            'package_height_cm',
            'payment_type',
            'declared_value',
            'cod_amount',
            'customer_shipping_fee',
            'courier_freight_cost',
            'nimbus_order_id',
            'nimbus_shipment_id',
            'awb_number',
            'courier_id',
            'courier_name',
            'routing_code',
            'service_type',
            'label_url',
            'manifest_url',
            'etd',
            'last_error',
            'receipt_printed_count',
            'first_printed_at',
            'last_printed_at',
            'is_approved',
            'is_booked_with_courier',
            'can_print_receipt',
            'customer_visible_state',
            'created_at',
            'updated_at',
        ]

    def get_customer_visible_state(self, obj):
        return obj.get_customer_visible_state()


class DeliveryShipmentDetailSerializer(DeliveryShipmentSummarySerializer):
    order_number = serializers.CharField(source='website_order.order_number', read_only=True)
    tracking_id = serializers.CharField(source='website_order.tracking_id', read_only=True)
    order_status = serializers.CharField(source='website_order.status', read_only=True)
    payment_method = serializers.CharField(source='website_order.payment_method', read_only=True)
    payment_status = serializers.CharField(source='website_order.payment_status', read_only=True)
    total_amount = serializers.DecimalField(source='website_order.total_amount', max_digits=12, decimal_places=2, read_only=True)
    shipping_zone = serializers.CharField(source='website_order.shipping_zone', read_only=True)
    shipping_bracket_label = serializers.CharField(source='website_order.shipping_bracket_label', read_only=True)
    delivery_address = serializers.JSONField(source='website_order.delivery_address', read_only=True)
    customer_name = serializers.CharField(source='website_order.customer.name', read_only=True)
    customer_mobile = serializers.CharField(source='website_order.customer.mobile', read_only=True)
    items = serializers.SerializerMethodField()
    tracking_events = DeliveryTrackingEventSerializer(many=True, read_only=True)
    audit_logs = DeliveryAuditLogSerializer(many=True, read_only=True)

    class Meta(DeliveryShipmentSummarySerializer.Meta):
        fields = DeliveryShipmentSummarySerializer.Meta.fields + [
            'website_order',
            'order_number',
            'tracking_id',
            'order_status',
            'payment_method',
            'payment_status',
            'total_amount',
            'shipping_zone',
            'shipping_bracket_label',
            'delivery_address',
            'customer_name',
            'customer_mobile',
            'items',
            'tracking_events',
            'audit_logs',
        ]

    def get_items(self, obj):
        res = []
        for oi in obj.website_order.items.select_related('item', 'item__hsn_code').order_by('id'):
            res.append({
                'id': oi.id,
                'item_id': oi.item_id,
                'item_name': oi.item_name,
                'item_uid': oi.item_uid,
                'quantity': oi.quantity,
                'unit_price': str(oi.unit_price),
                'total_price': str(oi.total_price),
                'hsn_code': oi.item.hsn_code.code if (oi.item and oi.item.hsn_code) else '',
                'unit_weight_grams': str(oi.item.weight) if (oi.item and oi.item.weight is not None) else None,
            })
        return res

from decimal import Decimal
from rest_framework import serializers
from delivery.serializers import DeliveryShipmentSummarySerializer
from inventory.models import Item, ItemImage, Category, SubCategory
from .models import Customer, WebsiteOrder, WebsiteOrderItem


class PublicItemImageSerializer(serializers.ModelSerializer):
    url = serializers.SerializerMethodField()

    class Meta:
        model = ItemImage
        fields = ['id', 'url', 'is_primary', 'order']

    def get_url(self, obj):
        if not obj.image:
            return None
        request = self.context.get('request')
        if request:
            return request.build_absolute_uri(obj.image.url)
        return obj.image.url


class PublicSubCategorySerializer(serializers.ModelSerializer):
    class Meta:
        model = SubCategory
        fields = ['id', 'name']


class PublicCategorySerializer(serializers.ModelSerializer):
    subcategories = PublicSubCategorySerializer(many=True, read_only=True)
    items_count = serializers.SerializerMethodField()

    class Meta:
        model = Category
        fields = ['id', 'name', 'description', 'icon', 'display_order', 'subcategories', 'items_count']

    def get_items_count(self, obj):
        return Item.objects.filter(
            subcategories__category=obj,
            is_listed_on_website=True
        ).distinct().count()


class PublicItemSerializer(serializers.ModelSerializer):
    categories = serializers.SerializerMethodField()
    subcategories = PublicSubCategorySerializer(many=True, read_only=True)
    images = PublicItemImageSerializer(many=True, read_only=True)
    primary_image_url = serializers.SerializerMethodField()
    in_stock = serializers.SerializerMethodField()

    class Meta:
        model = Item
        fields = [
            'id',
            'uid',
            'name',
            'selling_price',
            'mrp',
            'weight',
            'description',
            'quantity',
            'in_stock',
            'categories',
            'subcategories',
            'images',
            'primary_image_url',
            'created_at',
        ]

    def get_in_stock(self, obj):
        return (obj.quantity or 0) > 0

    def get_categories(self, obj):
        categories = obj.parent_categories
        return [{'id': c.id, 'name': c.name} for c in categories]

    def get_primary_image_url(self, obj):
        primary_img = obj.images.filter(is_primary=True).first() or obj.images.first()
        if primary_img and primary_img.image:
            request = self.context.get('request')
            if request:
                return request.build_absolute_uri(primary_img.image.url)
            return primary_img.image.url
        return None


class CustomerSerializer(serializers.ModelSerializer):
    class Meta:
        model = Customer
        fields = ['id', 'mobile', 'name', 'email', 'created_at']
        read_only_fields = ['id', 'created_at']


class WebsiteOrderItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = WebsiteOrderItem
        fields = ['id', 'item', 'item_name', 'item_uid', 'quantity', 'unit_price', 'total_price']
        read_only_fields = ['id', 'total_price']


class WebsiteOrderSerializer(serializers.ModelSerializer):
    items = WebsiteOrderItemSerializer(many=True, read_only=True)
    customer_mobile = serializers.CharField(source='customer.mobile', read_only=True)
    customer_name = serializers.CharField(source='customer.name', read_only=True)
    delivery_shipment = DeliveryShipmentSummarySerializer(read_only=True)
    customer_tracking = serializers.SerializerMethodField()

    class Meta:
        model = WebsiteOrder
        fields = [
            'id',
            'order_number',
            'tracking_id',
            'customer',
            'customer_mobile',
            'customer_name',
            'store',
            'status',
            'total_amount',
            'shipping_fee',
            'total_weight_grams',
            'shipping_zone',
            'shipping_bracket_label',
            'delivery_address',
            'payment_method',
            'payment_status',
            'payment_id',
            'notes',
            'stock_deducted',
            'stock_restored',
            'items',
            'delivery_shipment',
            'customer_tracking',
            'created_at',
            'updated_at',
        ]
        read_only_fields = [
            'id',
            'order_number',
            'tracking_id',
            'customer',
            'created_at',
            'updated_at',
        ]

    def get_customer_tracking(self, obj):
        return obj.get_customer_tracking_state()


class PublicOrderTrackingSerializer(serializers.ModelSerializer):
    """
    Customer-facing order serialization.
    Enforces strict 'PROCESSING' status masking until employee approval + booking succeed.
    """
    items = WebsiteOrderItemSerializer(many=True, read_only=True)
    customer_mobile = serializers.CharField(source='customer.mobile', read_only=True)
    customer_name = serializers.CharField(source='customer.name', read_only=True)
    status = serializers.SerializerMethodField()
    customer_status = serializers.SerializerMethodField()
    customer_status_label = serializers.SerializerMethodField()
    customer_status_message = serializers.SerializerMethodField()
    awb_number = serializers.SerializerMethodField()
    courier_name = serializers.SerializerMethodField()
    etd = serializers.SerializerMethodField()
    is_approved = serializers.SerializerMethodField()
    tracking_events = serializers.SerializerMethodField()

    class Meta:
        model = WebsiteOrder
        fields = [
            'id',
            'order_number',
            'tracking_id',
            'customer_mobile',
            'customer_name',
            'status',
            'customer_status',
            'customer_status_label',
            'customer_status_message',
            'is_approved',
            'awb_number',
            'courier_name',
            'etd',
            'total_amount',
            'shipping_fee',
            'total_weight_grams',
            'shipping_zone',
            'shipping_bracket_label',
            'delivery_address',
            'payment_method',
            'payment_status',
            'items',
            'tracking_events',
            'created_at',
            'updated_at',
        ]

    def _state(self, obj):
        cache_attr = '_cached_customer_tracking_state'
        if not hasattr(obj, cache_attr):
            setattr(obj, cache_attr, obj.get_customer_tracking_state())
        return getattr(obj, cache_attr)

    def get_status(self, obj):
        return self._state(obj)['customer_status']

    def get_customer_status(self, obj):
        return self._state(obj)['customer_status']

    def get_customer_status_label(self, obj):
        return self._state(obj)['customer_status_label']

    def get_customer_status_message(self, obj):
        return self._state(obj)['customer_status_message']

    def get_awb_number(self, obj):
        return self._state(obj)['awb_number']

    def get_courier_name(self, obj):
        return self._state(obj)['courier_name']

    def get_etd(self, obj):
        return self._state(obj)['etd']

    def get_is_approved(self, obj):
        return self._state(obj)['is_approved']

    def get_tracking_events(self, obj):
        state = self._state(obj)
        if not state['is_approved']:
            if state['customer_status'] == 'CANCELLED':
                return [{
                    'status_code': 'CANCELLED',
                    'status_label': 'Cancelled',
                    'location': '',
                    'remarks': state['customer_status_message'],
                    'event_time': obj.updated_at.isoformat() if obj.updated_at else obj.created_at.isoformat(),
                }]
            return [{
                'status_code': 'PROCESSING',
                'status_label': 'Processing',
                'location': 'Store Fulfillment Hub',
                'remarks': state['customer_status_message'],
                'event_time': obj.created_at.isoformat() if obj.created_at else None,
            }]

        shipment = getattr(obj, 'delivery_shipment', None)
        if not shipment:
            return []
        return [
            {
                'status_code': ev.status_code,
                'status_label': ev.status_label,
                'location': ev.location,
                'remarks': ev.remarks,
                'event_time': ev.event_time.isoformat() if ev.event_time else None,
            }
            for ev in shipment.tracking_events.order_by('-event_time', '-id')
        ]


class HeroSlideSerializer(serializers.ModelSerializer):
    class Meta:
        from .models import HeroSlide
        model = HeroSlide
        fields = [
            'id',
            'badge',
            'title',
            'subtitle',
            'button_text',
            'button_link',
            'image_url',
            'alt_text',
            'display_order',
            'is_active',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']


class ShopByCategoryCardSerializer(serializers.ModelSerializer):
    category_name = serializers.CharField(source='category.name', read_only=True, allow_null=True)

    class Meta:
        from .models import ShopByCategoryCard
        model = ShopByCategoryCard
        fields = [
            'id',
            'title',
            'subtitle',
            'badge',
            'image_url',
            'category',
            'category_name',
            'link_url',
            'display_order',
            'is_active',
            'created_at',
            'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']



class DealOfTheDaySerializer(serializers.ModelSerializer):
    item_id = serializers.IntegerField(source='item.id', read_only=True)
    item_name = serializers.CharField(source='item.name', read_only=True)
    item_uid = serializers.CharField(source='item.uid', read_only=True)
    item_in_stock = serializers.SerializerMethodField()
    item_quantity = serializers.IntegerField(source='item.quantity', read_only=True)
    item_image_url = serializers.SerializerMethodField()
    item_weight = serializers.DecimalField(source='item.weight', max_digits=10, decimal_places=2, read_only=True)
    is_expired = serializers.SerializerMethodField()
    is_complete = serializers.SerializerMethodField()
    missing_requirements = serializers.SerializerMethodField()

    class Meta:
        from .models import DealOfTheDay
        model = DealOfTheDay
        fields = [
            'id',
            'item',
            'item_id',
            'item_name',
            'item_uid',
            'item_in_stock',
            'item_quantity',
            'item_image_url',
            'item_weight',
            'deal_selling_price',
            'deal_mrp',
            'discount_percentage',
            'original_selling_price',
            'original_mrp',
            'starts_at',
            'ends_at',
            'is_active',
            'is_expired',
            'is_complete',
            'missing_requirements',
            'custom_badge',
            'created_at',
            'updated_at',
        ]
        read_only_fields = [
            'id',
            'discount_percentage',
            'original_selling_price',
            'original_mrp',
            'created_at',
            'updated_at',
        ]

    def get_item_in_stock(self, obj):
        return (obj.item.quantity or 0) > 0

    def get_is_expired(self, obj):
        return obj.is_expired()

    def get_is_complete(self, obj):
        has_img = obj.item.images.exists()
        has_wt = obj.item.weight is not None and obj.item.weight > Decimal('0.00')
        return bool(has_img and has_wt)

    def get_missing_requirements(self, obj):
        missing = []
        if not obj.item.images.exists():
            missing.append("image")
        if obj.item.weight is None or obj.item.weight <= Decimal('0.00'):
            missing.append("weight")
        return missing

    def get_item_image_url(self, obj):
        img = obj.item.images.filter(is_primary=True).first() or obj.item.images.first()
        if img and img.image:
            request = self.context.get('request')
            if request:
                return request.build_absolute_uri(img.image.url)
            return img.image.url
        return None



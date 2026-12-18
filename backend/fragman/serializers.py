from decimal import Decimal
from rest_framework import serializers
from .models import (
    FragmanStoreConfig,
    FragmanRawMaterial,
    FragmanRawMaterialMovement,
    FragmanPerfumePreset,
    FragmanPresetIngredient,
    FragmanPresetBottlePrice,
    FragmanProduct,
    FragmanProductionBatch,
    FragmanCustomer,
    FragmanVIPCardTransaction,
    FragmanSaleOrder,
    FragmanSaleOrderItem,
    FragmanOrderPaymentTransaction,
    FragmanSaleOrderEditLog,
    FragmanCounterPayout,
    FragmanDailyRegisterShift,
    FragmanOperatingExpense,
    FragmanOwnerExpenseRecord,
    FragmanExpenseAttachment,
    FragmanAuditLog,
)


class FragmanStoreConfigSerializer(serializers.ModelSerializer):
    class Meta:
        model = FragmanStoreConfig
        fields = '__all__'


class FragmanRawMaterialSerializer(serializers.ModelSerializer):
    is_low_stock = serializers.SerializerMethodField()
    stock_value = serializers.SerializerMethodField()

    class Meta:
        model = FragmanRawMaterial
        fields = '__all__'
        read_only_fields = ['created_at', 'updated_at']

    def get_is_low_stock(self, obj):
        return Decimal(obj.stock_qty) <= Decimal(obj.low_stock_threshold)

    def get_stock_value(self, obj):
        val = (Decimal(obj.stock_qty) * Decimal(obj.cost_per_unit)).quantize(Decimal('0.01'))
        return str(val)


class FragmanRawMaterialMovementSerializer(serializers.ModelSerializer):
    raw_material_name = serializers.CharField(source='raw_material.name', read_only=True)
    raw_material_unit = serializers.CharField(source='raw_material.unit', read_only=True)
    raw_material_type = serializers.CharField(source='raw_material.material_type', read_only=True)

    class Meta:
        model = FragmanRawMaterialMovement
        fields = '__all__'


class FragmanPresetIngredientSerializer(serializers.ModelSerializer):
    raw_material_name = serializers.CharField(source='raw_material.name', read_only=True)
    raw_material_type = serializers.CharField(source='raw_material.material_type', read_only=True)
    raw_material_unit = serializers.CharField(source='raw_material.unit', read_only=True)
    raw_material_stock_qty = serializers.DecimalField(source='raw_material.stock_qty', max_digits=14, decimal_places=3, read_only=True)
    raw_material_cost_per_unit = serializers.DecimalField(source='raw_material.cost_per_unit', max_digits=12, decimal_places=4, read_only=True)

    class Meta:
        model = FragmanPresetIngredient
        fields = [
            'id', 'raw_material', 'raw_material_name', 'raw_material_type',
            'raw_material_unit', 'raw_material_stock_qty', 'raw_material_cost_per_unit', 'percentage',
        ]


class FragmanProductSerializer(serializers.ModelSerializer):
    preset_name = serializers.CharField(source='preset.name', read_only=True, default='')
    packaging_material_name = serializers.CharField(source='packaging_material.name', read_only=True, default='')
    active_batches_count = serializers.SerializerMethodField()

    class Meta:
        model = FragmanProduct
        fields = '__all__'
        read_only_fields = ['created_at', 'updated_at']

    def get_active_batches_count(self, obj):
        if hasattr(obj, '_active_batches_count'):
            return obj._active_batches_count
        return obj.production_batches.filter(
            status=FragmanProductionBatch.STATUS_ACTIVE,
            bottles_remaining__gt=0,
        ).count()


class FragmanPresetBottlePriceSerializer(serializers.ModelSerializer):
    packaging_material_name = serializers.CharField(source='packaging_material.name', read_only=True, default='')

    class Meta:
        model = FragmanPresetBottlePrice
        fields = ['id', 'bottle_size_ml', 'selling_price', 'mrp', 'packaging_material', 'packaging_material_name', 'is_active']


class FragmanPerfumePresetSerializer(serializers.ModelSerializer):
    ingredients = FragmanPresetIngredientSerializer(many=True)
    bottle_prices = FragmanPresetBottlePriceSerializer(many=True, required=False)
    bottle_products = FragmanProductSerializer(many=True, read_only=True)
    cost_per_ml = serializers.SerializerMethodField()
    total_available_ml = serializers.SerializerMethodField()
    in_store_ml = serializers.SerializerMethodField()
    in_storage_ml = serializers.SerializerMethodField()
    active_batches_count = serializers.SerializerMethodField()

    class Meta:
        model = FragmanPerfumePreset
        fields = [
            'id', 'name', 'code', 'uid', 'concentration_label', 'hsn_code', 'gst_rate', 'description',
            'is_active', 'ingredients', 'bottle_prices', 'bottle_products', 'cost_per_ml',
            'total_available_ml', 'in_store_ml', 'in_storage_ml', 'active_batches_count',
            'created_at', 'updated_at',
        ]
        read_only_fields = ['created_at', 'updated_at']

    def get_cost_per_ml(self, obj):
        return str(obj.computed_cost_per_ml)

    def _active_batches(self, obj):
        return obj.production_batches.filter(
            status=FragmanProductionBatch.STATUS_ACTIVE,
            volume_remaining_ml__gt=0,
        )

    def get_total_available_ml(self, obj):
        return float(sum((Decimal(b.volume_remaining_ml) for b in self._active_batches(obj)), Decimal('0.000')))

    def get_in_store_ml(self, obj):
        return float(sum((Decimal(b.volume_remaining_ml) for b in self._active_batches(obj).filter(location='store')), Decimal('0.000')))

    def get_in_storage_ml(self, obj):
        return float(sum((Decimal(b.volume_remaining_ml) for b in self._active_batches(obj).filter(location='storage')), Decimal('0.000')))

    def get_active_batches_count(self, obj):
        return self._active_batches(obj).count()

    def validate_ingredients(self, value):
        if not value:
            raise serializers.ValidationError("At least one raw material ingredient is required.")
        seen = set()
        total = Decimal('0.00')
        for item in value:
            rm = item['raw_material']
            pct = Decimal(item['percentage'])
            if pct <= 0:
                raise serializers.ValidationError(f"Percentage for {rm.name} must be greater than 0.")
            if rm.id in seen:
                raise serializers.ValidationError(f"Duplicate raw material '{rm.name}' in formula.")
            seen.add(rm.id)
            total += pct
        if total != Decimal('100.00'):
            raise serializers.ValidationError(
                f"Formula percentages must total exactly 100.00% (currently {total:.2f}%)."
            )
        return value

    def create(self, validated_data):
        ingredients_data = validated_data.pop('ingredients')
        bottle_prices_data = validated_data.pop('bottle_prices', [])
        preset = FragmanPerfumePreset.objects.create(**validated_data)
        for ing in ingredients_data:
            FragmanPresetIngredient.objects.create(preset=preset, **ing)
        for bp in bottle_prices_data:
            FragmanPresetBottlePrice.objects.create(preset=preset, **bp)
        return preset

    def update(self, instance, validated_data):
        ingredients_data = validated_data.pop('ingredients', None)
        bottle_prices_data = validated_data.pop('bottle_prices', None)
        for attr, val in validated_data.items():
            setattr(instance, attr, val)
        instance.save()
        if ingredients_data is not None:
            instance.ingredients.all().delete()
            for ing in ingredients_data:
                FragmanPresetIngredient.objects.create(preset=instance, **ing)
        if bottle_prices_data is not None:
            instance.bottle_prices.all().delete()
            for bp in bottle_prices_data:
                FragmanPresetBottlePrice.objects.create(preset=instance, **bp)
        return instance


class FragmanProductionBatchSerializer(serializers.ModelSerializer):
    selling_price = serializers.DecimalField(source='product.selling_price', max_digits=12, decimal_places=2, read_only=True)
    mrp = serializers.DecimalField(source='product.mrp', max_digits=12, decimal_places=2, read_only=True)
    uid = serializers.CharField(source='product.uid', read_only=True)

    class Meta:
        model = FragmanProductionBatch
        fields = '__all__'


class FragmanVIPCardTransactionSerializer(serializers.ModelSerializer):
    class Meta:
        model = FragmanVIPCardTransaction
        fields = '__all__'


class FragmanCustomerSerializer(serializers.ModelSerializer):
    order_count = serializers.SerializerMethodField()
    total_spent = serializers.SerializerMethodField()
    balance_due = serializers.SerializerMethodField()
    last_order_at = serializers.SerializerMethodField()

    class Meta:
        model = FragmanCustomer
        fields = '__all__'

    def get_order_count(self, obj):
        return obj.sale_orders.filter(is_superseded=False).exclude(status='cancelled').count()

    def get_total_spent(self, obj):
        total = sum(
            (o.total_amount for o in obj.sale_orders.filter(is_superseded=False).exclude(status__in=['cancelled', 'refunded'])),
            Decimal('0.00'),
        )
        return str(total.quantize(Decimal('0.01')))

    def get_balance_due(self, obj):
        total = sum(
            (o.balance_due for o in obj.sale_orders.filter(is_superseded=False).exclude(status='cancelled')),
            Decimal('0.00'),
        )
        return str(total.quantize(Decimal('0.01')))

    def get_last_order_at(self, obj):
        latest = obj.sale_orders.filter(is_superseded=False).exclude(status='cancelled').order_by('-created_at').first()
        return latest.created_at.isoformat() if latest else None


class FragmanSaleOrderItemSerializer(serializers.ModelSerializer):
    class Meta:
        model = FragmanSaleOrderItem
        fields = '__all__'


class FragmanOrderPaymentTransactionSerializer(serializers.ModelSerializer):
    class Meta:
        model = FragmanOrderPaymentTransaction
        fields = '__all__'


class FragmanSaleOrderEditLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = FragmanSaleOrderEditLog
        fields = '__all__'


class FragmanSaleOrderSerializer(serializers.ModelSerializer):
    items = FragmanSaleOrderItemSerializer(many=True, read_only=True)
    payments = FragmanOrderPaymentTransactionSerializer(many=True, read_only=True)
    edit_logs = FragmanSaleOrderEditLogSerializer(many=True, read_only=True)
    store_name = serializers.SerializerMethodField()
    store_details = serializers.SerializerMethodField()

    class Meta:
        model = FragmanSaleOrder
        fields = '__all__'

    def _get_store_cfg(self):
        cfg = self.context.get('store_config')
        if cfg is None:
            cfg = FragmanStoreConfig.get_active_config()
            self.context['store_config'] = cfg
        return cfg

    def get_store_name(self, obj):
        return self._get_store_cfg().store_name

    def get_store_details(self, obj):
        cfg = self._get_store_cfg()
        return {
            'name': cfg.store_name,
            'tagline': cfg.tagline,
            'address': cfg.address,
            'city': cfg.city,
            'state': cfg.state,
            'pincode': cfg.pincode,
            'phone': cfg.phone,
            'email': cfg.email,
            'gst_number': cfg.gst_number,
        }


class FragmanCounterPayoutSerializer(serializers.ModelSerializer):
    category_display = serializers.CharField(source='get_category_display', read_only=True)
    payment_method_display = serializers.CharField(source='get_payment_method_display', read_only=True)

    class Meta:
        model = FragmanCounterPayout
        fields = '__all__'
        read_only_fields = ['payout_number', 'created_at', 'updated_at']


class FragmanDailyRegisterShiftSerializer(serializers.ModelSerializer):
    net_handover_cash = serializers.SerializerMethodField()

    class Meta:
        model = FragmanDailyRegisterShift
        fields = '__all__'
        read_only_fields = ['shift_number', 'created_at', 'updated_at']

    def get_net_handover_cash(self, obj):
        val = obj.net_handover_cash
        return str(val) if val is not None else None


class FragmanOperatingExpenseSerializer(serializers.ModelSerializer):
    category_display = serializers.CharField(source='get_category_display', read_only=True)

    class Meta:
        model = FragmanOperatingExpense
        fields = '__all__'
        read_only_fields = ['expense_number', 'created_at', 'updated_at']


class FragmanExpenseAttachmentSerializer(serializers.ModelSerializer):
    class Meta:
        model = FragmanExpenseAttachment
        fields = ['id', 'file', 'file_name', 'created_at']


class FragmanAuditLogSerializer(serializers.ModelSerializer):
    class Meta:
        model = FragmanAuditLog
        fields = '__all__'


class FragmanOwnerExpenseRecordSerializer(serializers.ModelSerializer):
    attachments = FragmanExpenseAttachmentSerializer(many=True, read_only=True)

    class Meta:
        model = FragmanOwnerExpenseRecord
        fields = '__all__'
        read_only_fields = ['record_number', 'created_at', 'updated_at']

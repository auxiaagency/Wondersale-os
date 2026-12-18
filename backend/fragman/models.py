from decimal import Decimal
from django.db import models, transaction
from django.utils import timezone


DEFAULT_FRAGMAN_RECEIPT_TERMS = (
    "1. **Check before you leave.** Please verify fragrance name, bottle size, quantity, and seal condition at the counter.\n"
    "2. **No return on opened or sprayed bottles.** Due to hygiene and fragrance integrity, opened, unsealed, or used perfumes cannot be returned or exchanged.\n"
    "3. **Exchange window.** Unopened, sealed bottles in original packaging may be exchanged within 2 days with this original bill.\n"
    "4. **Storage care.** Store perfumes in a cool, dry place away from direct sunlight and heat.\n"
    "5. **Prices and taxes.** Prices include applicable GST unless stated otherwise.\n"
    "6. **Bill is proof of purchase.** Please retain this bill for any support or exchange."
)


class FragmanSequence(models.Model):
    """
    Isolated atomic sequence counter for Fragman invoices, batches, payouts, and register shifts.
    """
    name = models.CharField(max_length=64, unique=True, db_index=True)
    current_value = models.PositiveBigIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'Fragman Sequence'
        verbose_name_plural = 'Fragman Sequences'

    def __str__(self):
        return f"{self.name} -> {self.current_value}"

    @classmethod
    def get_next_val(cls, seq_name: str) -> int:
        seq_obj, _ = cls.objects.select_for_update().get_or_create(
            name=seq_name,
            defaults={'current_value': 0},
        )
        seq_obj.current_value += 1
        seq_obj.save(update_fields=['current_value', 'updated_at'])
        return seq_obj.current_value


class FragmanStoreConfig(models.Model):
    """
    Self-contained store & print settings for Fragman receipts, GST, and branding.
    Initially seeded with Wondersale's GSTIN/contact info so it matches out-of-the-box,
    and completely editable under Fragman Settings.
    """
    store_name = models.CharField(max_length=255, default='FRAGMAN')
    tagline = models.CharField(max_length=255, blank=True, default='FINE FRAGRANCES & PERFUMERY')
    address = models.TextField(blank=True, default='')
    city = models.CharField(max_length=100, blank=True, default='')
    state = models.CharField(max_length=100, blank=True, default='')
    pincode = models.CharField(max_length=20, blank=True, default='')
    phone = models.CharField(max_length=30, blank=True, default='')
    email = models.EmailField(blank=True, default='')
    gst_number = models.CharField(max_length=50, blank=True, default='')
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal('18.00'))
    gst_calculation_mode = models.CharField(
        max_length=20,
        default='all',
        choices=[('all', 'All Revenue (Cash + UPI)'), ('upi_only', 'UPI Payments Only')],
    )
    enable_gst = models.BooleanField(default=True)
    receipt_terms_text = models.TextField(blank=True, default=DEFAULT_FRAGMAN_RECEIPT_TERMS)
    receipt_terms_font_size = models.CharField(max_length=16, default='0.58rem')
    timezone = models.CharField(max_length=64, default='Asia/Kolkata')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = 'Fragman Store Config'
        verbose_name_plural = 'Fragman Store Configs'

    def __str__(self):
        return f"{self.store_name} ({self.gst_number or 'No GST'})"

    @classmethod
    def get_active_config(cls):
        cfg = cls.objects.order_by('id').first()
        if cfg:
            return cfg
        # Seed initial GSTIN / store contact from Wondersale's active Store if available
        seed_defaults = {
            'store_name': 'FRAGMAN',
            'tagline': 'FINE FRAGRANCES & PERFUMERY',
            'gst_number': '23ANGPK5446D2Z8',
        }
        try:
            from inventory.models import Store
            ws_store = Store.objects.filter(is_active=True).first() or Store.objects.first()
            if ws_store:
                seed_defaults.update({
                    'address': ws_store.address or '',
                    'city': ws_store.city or '',
                    'state': ws_store.state or '',
                    'pincode': ws_store.pincode or '',
                    'phone': ws_store.phone or '',
                    'email': ws_store.email or '',
                    'gst_number': ws_store.gst_number or seed_defaults['gst_number'],
                    'gst_rate': ws_store.gst_rate or Decimal('18.00'),
                    'enable_gst': ws_store.enable_gst,
                    'gst_calculation_mode': ws_store.gst_calculation_mode or 'all',
                    'timezone': ws_store.timezone or 'Asia/Kolkata',
                })
        except Exception:
            pass
        cfg, _ = cls.objects.get_or_create(id=1, defaults=seed_defaults)
        return cfg


class FragmanRawMaterial(models.Model):
    """
    Raw materials for perfume blending: Fragrance Oils, Perfumer's Alcohol,
    Additives/Fixatives, and Packaging (empty bottles/atomizers/boxes).
    """
    TYPE_OIL = 'oil'
    TYPE_ALCOHOL = 'alcohol'
    TYPE_ADDITIVE = 'additive'
    TYPE_PACKAGING = 'packaging'
    TYPE_CHOICES = [
        (TYPE_OIL, 'Fragrance Oil'),
        (TYPE_ALCOHOL, 'Alcohol / Base'),
        (TYPE_ADDITIVE, 'Additive / Fixative'),
        (TYPE_PACKAGING, 'Packaging / Bottle'),
    ]

    UNIT_ML = 'ml'
    UNIT_G = 'g'
    UNIT_PCS = 'pcs'
    UNIT_CHOICES = [
        (UNIT_ML, 'ml'),
        (UNIT_G, 'g'),
        (UNIT_PCS, 'pcs'),
    ]

    name = models.CharField(max_length=255, unique=True, db_index=True)
    sku = models.CharField(max_length=64, unique=True, blank=True, db_index=True)
    material_type = models.CharField(max_length=20, choices=TYPE_CHOICES, default=TYPE_OIL, db_index=True)
    unit = models.CharField(max_length=10, choices=UNIT_CHOICES, default=UNIT_ML)
    capacity_ml = models.DecimalField(
        max_digits=10,
        decimal_places=2,
        null=True,
        blank=True,
        help_text="Bottle volume capacity in ml (for packaging bottles)."
    )
    stock_qty = models.DecimalField(max_digits=14, decimal_places=3, default=Decimal('0.000'))
    cost_per_unit = models.DecimalField(
        max_digits=12,
        decimal_places=4,
        default=Decimal('0.0000'),
        help_text="Cost per ml (or per piece for packaging) in INR."
    )
    low_stock_threshold = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal('100.000'))
    supplier_name = models.CharField(max_length=255, blank=True, default='')
    notes = models.TextField(blank=True, default='')
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['material_type', 'name']
        verbose_name = 'Fragman Raw Material'
        verbose_name_plural = 'Fragman Raw Materials'

    def save(self, *args, **kwargs):
        if not self.sku:
            prefix_map = {
                self.TYPE_OIL: 'RM-OIL',
                self.TYPE_ALCOHOL: 'RM-ALC',
                self.TYPE_ADDITIVE: 'RM-ADD',
                self.TYPE_PACKAGING: 'RM-PKG',
            }
            prefix = prefix_map.get(self.material_type, 'RM-MAT')
            with transaction.atomic():
                seq = FragmanSequence.get_next_val(f'seq_{prefix}')
                self.sku = f"{prefix}-{seq:04d}"
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.stock_qty} {self.unit})"


class FragmanRawMaterialMovement(models.Model):
    """
    Immutable stock audit trail for every raw material addition, batch deduction, reversal, or wastage.
    """
    MOVE_PURCHASE = 'purchase'
    MOVE_PRODUCTION = 'batch_production'
    MOVE_REVERSAL = 'batch_reversal'
    MOVE_WASTAGE = 'wastage'
    MOVE_ADJUSTMENT = 'manual_adjustment'
    MOVE_CHOICES = [
        (MOVE_PURCHASE, 'Purchase / Restock'),
        (MOVE_PRODUCTION, 'Batch Production Deduction'),
        (MOVE_REVERSAL, 'Batch Reversal Restore'),
        (MOVE_WASTAGE, 'Wastage / Spillage'),
        (MOVE_ADJUSTMENT, 'Manual Adjustment'),
    ]

    raw_material = models.ForeignKey(
        FragmanRawMaterial,
        on_delete=models.CASCADE,
        related_name='movements',
    )
    movement_type = models.CharField(max_length=30, choices=MOVE_CHOICES, db_index=True)
    quantity_change = models.DecimalField(max_digits=14, decimal_places=3)
    balance_after = models.DecimalField(max_digits=14, decimal_places=3)
    unit_cost_snapshot = models.DecimalField(max_digits=12, decimal_places=4, default=Decimal('0.0000'))
    total_cost_impact = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0.00'))
    reference = models.CharField(max_length=100, blank=True, default='', db_index=True)
    performed_by_staff_id = models.CharField(max_length=64, blank=True, default='')
    performed_by_name = models.CharField(max_length=255, blank=True, default='System')
    notes = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = 'Fragman Raw Material Movement'
        verbose_name_plural = 'Fragman Raw Material Movements'


class FragmanPerfumePreset(models.Model):
    """
    Perfume formula preset (e.g. IceFresh = 15% Oil 1 + 85% Alcohol).
    """
    name = models.CharField(max_length=255, unique=True, db_index=True)
    code = models.CharField(max_length=64, unique=True, blank=True, db_index=True)
    uid = models.CharField(max_length=64, unique=True, blank=True, db_index=True)
    concentration_label = models.CharField(max_length=64, blank=True, default='EDP')
    hsn_code = models.CharField(max_length=16, blank=True, default='3303')
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal('18.00'))
    description = models.TextField(blank=True, default='')
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['name']
        verbose_name = 'Fragman Perfume Preset'
        verbose_name_plural = 'Fragman Perfume Presets'

    def save(self, *args, **kwargs):
        if not self.code:
            with transaction.atomic():
                seq = FragmanSequence.get_next_val('seq_FRG_PRESET')
                self.code = f"FRG-PRE-{seq:04d}"
        if not self.uid:
            with transaction.atomic():
                seq = FragmanSequence.get_next_val('seq_FRG_PUID')
                self.uid = f"FRG-{seq:05d}"
        super().save(*args, **kwargs)

    @property
    def computed_cost_per_ml(self) -> Decimal:
        total = Decimal('0.0000')
        for ing in self.ingredients.select_related('raw_material').all():
            total += (Decimal(ing.percentage) / Decimal('100')) * Decimal(ing.raw_material.cost_per_unit)
        return total.quantize(Decimal('0.0001'))

    def __str__(self):
        return f"{self.name} ({self.concentration_label})"


class FragmanPresetIngredient(models.Model):
    """
    Percentage allocation of a raw material inside a perfume preset.
    Total percentage across all ingredients for a preset must equal 100.00%.
    """
    preset = models.ForeignKey(
        FragmanPerfumePreset,
        on_delete=models.CASCADE,
        related_name='ingredients',
    )
    raw_material = models.ForeignKey(
        FragmanRawMaterial,
        on_delete=models.PROTECT,
        related_name='preset_usages',
    )
    percentage = models.DecimalField(max_digits=6, decimal_places=2)

    class Meta:
        unique_together = [('preset', 'raw_material')]
        ordering = ['-percentage', 'id']
        verbose_name = 'Fragman Preset Ingredient'
        verbose_name_plural = 'Fragman Preset Ingredients'

    def __str__(self):
        return f"{self.preset.name}: {self.percentage}% {self.raw_material.name}"


class FragmanPresetBottlePrice(models.Model):
    """
    Bottle-size selling price configuration per Perfume Preset (e.g. 10ml, 20ml, 30ml, 50ml, 100ml).
    No pre-filled bottle stock is stored; bottle size is chosen at POS billing time.
    """
    preset = models.ForeignKey(
        FragmanPerfumePreset,
        on_delete=models.CASCADE,
        related_name='bottle_prices',
    )
    bottle_size_ml = models.DecimalField(max_digits=10, decimal_places=2)
    selling_price = models.DecimalField(max_digits=12, decimal_places=2)
    mrp = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    packaging_material = models.ForeignKey(
        FragmanRawMaterial,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='bottle_price_links',
        help_text="Optional empty bottle deducted 1 pc at POS billing time."
    )
    is_active = models.BooleanField(default=True)

    class Meta:
        unique_together = [('preset', 'bottle_size_ml')]
        ordering = ['bottle_size_ml']
        verbose_name = 'Fragman Preset Bottle Price'
        verbose_name_plural = 'Fragman Preset Bottle Prices'

    def __str__(self):
        return f"{self.preset.name} {self.bottle_size_ml:g}ml - ₹{self.selling_price}"


class FragmanProduct(models.Model):
    """
    Individual sellable bottle-size SKU (e.g., 'IceFresh 50ml', 'IceFresh 100ml', 'IceFresh 10ml').
    Stock is always tracked per bottle size and synchronized with FragmanProductionBatch.bottles_remaining.
    """
    preset = models.ForeignKey(
        FragmanPerfumePreset,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='bottle_products',
    )
    name = models.CharField(max_length=255, db_index=True)
    uid = models.CharField(max_length=64, unique=True, blank=True, db_index=True)
    bottle_size_ml = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal('50.00'))
    packaging_material = models.ForeignKey(
        FragmanRawMaterial,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='packaged_products',
        help_text="Optional packaging bottle material deducted 1 pc per bottle produced."
    )
    stock_qty = models.PositiveIntegerField(default=0)
    cost_price = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    selling_price = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    mrp = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    hsn_code = models.CharField(max_length=16, blank=True, default='3303')
    gst_rate = models.DecimalField(max_digits=5, decimal_places=2, default=Decimal('18.00'))
    image = models.ImageField(upload_to='fragman_products/', null=True, blank=True)
    is_active = models.BooleanField(default=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['name', 'bottle_size_ml']
        verbose_name = 'Fragman Perfume Product'
        verbose_name_plural = 'Fragman Perfume Products'

    def save(self, *args, **kwargs):
        if not self.uid:
            with transaction.atomic():
                seq = FragmanSequence.get_next_val('seq_FRG_UID')
                self.uid = f"FRG-{seq:05d}"
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} ({self.bottle_size_ml:g}ml) - {self.stock_qty} bottles"


class FragmanProductionBatch(models.Model):
    """
    Individual production batch record with its own unique Batch ID (FRG-BATCH-...).
    Tracks remaining bottles per batch so POS cashiers select an exact batch at checkout.
    """
    STATUS_ACTIVE = 'active'
    STATUS_DEPLETED = 'depleted'
    STATUS_REVERSED = 'reversed'
    STATUS_CHOICES = [
        (STATUS_ACTIVE, 'Active (In Stock)'),
        (STATUS_DEPLETED, 'Depleted (Sold Out)'),
        (STATUS_REVERSED, 'Reversed'),
    ]

    LOCATION_STORE = 'store'
    LOCATION_STORAGE = 'storage'
    LOCATION_CHOICES = [
        (LOCATION_STORE, 'In Store'),
        (LOCATION_STORAGE, 'In Storage'),
    ]

    batch_number = models.CharField(max_length=64, unique=True, db_index=True)
    preset = models.ForeignKey(
        FragmanPerfumePreset,
        on_delete=models.PROTECT,
        related_name='production_batches',
    )
    product = models.ForeignKey(
        FragmanProduct,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='production_batches',
    )
    preset_name_snapshot = models.CharField(max_length=255)
    product_name_snapshot = models.CharField(max_length=255, blank=True, default='')
    bottle_size_ml_snapshot = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal('0.00'))
    bottles_produced = models.PositiveIntegerField(default=0)
    bottles_remaining = models.PositiveIntegerField(default=0)
    volume_produced_ml = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal('0.000'))
    volume_remaining_ml = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal('0.000'))
    total_volume_ml = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal('0.000'))
    ingredient_breakdown = models.JSONField(default=list, blank=True)
    total_raw_material_cost = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    cost_per_ml = models.DecimalField(max_digits=12, decimal_places=4, default=Decimal('0.0000'))
    cost_per_bottle = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    made_at = models.DateTimeField(default=timezone.now, db_index=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_ACTIVE, db_index=True)
    location = models.CharField(max_length=20, choices=LOCATION_CHOICES, default=LOCATION_STORE, db_index=True)
    produced_by_staff_id = models.CharField(max_length=64, blank=True, default='')
    produced_by_name = models.CharField(max_length=255, blank=True, default='Staff')
    notes = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-made_at', '-id']
        verbose_name = 'Fragman Production Batch'
        verbose_name_plural = 'Fragman Production Batches'

    def save(self, *args, **kwargs):
        if not self.batch_number:
            today_str = timezone.localtime(self.made_at or timezone.now()).strftime('%Y%m%d')
            with transaction.atomic():
                seq = FragmanSequence.get_next_val(f'seq_FRG_BATCH_{today_str}')
                self.batch_number = f"FRG-BATCH-{today_str}-{seq:04d}"
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.batch_number} ({self.product_name_snapshot}: {self.bottles_remaining}/{self.bottles_produced})"


class FragmanCustomer(models.Model):
    """Isolated Fragman customer directory & VIP card balance."""
    name = models.CharField(max_length=255, blank=True, default='')
    phone = models.CharField(max_length=30, unique=True, db_index=True)
    email = models.EmailField(blank=True, default='')
    gst_number = models.CharField(max_length=50, blank=True, default='')
    vip_card_uid = models.CharField(max_length=100, unique=True, null=True, blank=True, db_index=True)
    vip_balance = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    notes = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at']
        verbose_name = 'Fragman Customer'
        verbose_name_plural = 'Fragman Customers'

    def __str__(self):
        return f"{self.name or 'Customer'} ({self.phone})"


class FragmanVIPCardTransaction(models.Model):
    customer = models.ForeignKey(FragmanCustomer, on_delete=models.CASCADE, related_name='vip_transactions')
    transaction_type = models.CharField(
        max_length=20,
        choices=[('recharge', 'Recharge'), ('purchase', 'Purchase'), ('refund', 'Refund')],
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    payment_method = models.CharField(max_length=30, blank=True, default='cash')
    balance_after = models.DecimalField(max_digits=12, decimal_places=2)
    reference = models.CharField(max_length=100, blank=True, default='')
    staff_name = models.CharField(max_length=255, blank=True, default='Cashier')
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at']


class FragmanDailyRegisterShift(models.Model):
    STATUS_OPEN = 'open'
    STATUS_CLOSED = 'closed'
    STATUS_CHOICES = [
        (STATUS_OPEN, 'Open / In Progress'),
        (STATUS_CLOSED, 'Closed / Reconciled'),
    ]

    shift_number = models.CharField(max_length=64, unique=True, db_index=True)
    cashier_staff_id = models.CharField(max_length=64, blank=True, default='')
    cashier_name = models.CharField(max_length=255, default='Cashier')
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_OPEN, db_index=True)
    opened_at = models.DateTimeField(default=timezone.now)
    opening_cash = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    opening_notes = models.TextField(blank=True, default='')
    closed_at = models.DateTimeField(null=True, blank=True)
    closing_cash_counted = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    cash_sales_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    cash_payouts_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    expected_cash = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    cash_difference = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    closing_notes = models.TextField(blank=True, default='')
    closed_by_staff_id = models.CharField(max_length=64, blank=True, default='')
    closed_by_name = models.CharField(max_length=255, blank=True, default='')
    post_close_payouts_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    is_discrepancy_settled = models.BooleanField(default=False, db_index=True)
    settled_at = models.DateTimeField(null=True, blank=True)
    settled_by_name = models.CharField(max_length=255, blank=True, default='')
    settlement_action = models.CharField(max_length=50, blank=True, default='')
    settlement_notes = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-opened_at', '-id']

    @property
    def net_handover_cash(self):
        if self.closing_cash_counted is not None:
            return self.closing_cash_counted - self.post_close_payouts_amount
        return None

    def save(self, *args, **kwargs):
        if not self.shift_number:
            today_str = timezone.now().strftime('%Y%m%d')
            with transaction.atomic():
                seq = FragmanSequence.get_next_val(f'seq_FRG_REG_{today_str}')
                self.shift_number = f"FRG-REG-{today_str}-{seq:04d}"
        super().save(*args, **kwargs)


class FragmanSaleOrder(models.Model):
    """
    Fragman POS invoice / return / exchange record.
    Excludes historical/backdated past-bill migration features by design.
    """
    STATUS_COMPLETED = 'completed'
    STATUS_PARTIAL = 'partial'
    STATUS_REFUNDED = 'refunded'
    STATUS_CANCELLED = 'cancelled'
    STATUS_CHOICES = [
        (STATUS_COMPLETED, 'Completed'),
        (STATUS_PARTIAL, 'Partially Paid (Due)'),
        (STATUS_REFUNDED, 'Refunded'),
        (STATUS_CANCELLED, 'Cancelled'),
    ]

    PAYMENT_CASH = 'cash'
    PAYMENT_CARD = 'card'
    PAYMENT_VIP_CARD = 'vip_card'
    PAYMENT_UPI = 'upi'
    PAYMENT_SPLIT = 'split'
    PAYMENT_PARTIAL = 'partial'
    PAYMENT_OTHER = 'other'
    PAYMENT_CHOICES = [
        (PAYMENT_CASH, 'Cash'),
        (PAYMENT_UPI, 'UPI / QR Code'),
        (PAYMENT_VIP_CARD, 'VIP Card'),
        (PAYMENT_CARD, 'Debit / Credit Card'),
        (PAYMENT_SPLIT, 'Split Payment (Cash + UPI)'),
        (PAYMENT_PARTIAL, 'Partial Payment (Due / Khata)'),
        (PAYMENT_OTHER, 'Other'),
    ]

    invoice_number = models.CharField(max_length=64, unique=True, db_index=True)
    cashier_staff_id = models.CharField(max_length=64, blank=True, default='')
    cashier_name = models.CharField(max_length=255, blank=True, default='Cashier')
    customer = models.ForeignKey(FragmanCustomer, on_delete=models.SET_NULL, null=True, blank=True, related_name='sale_orders')
    customer_phone = models.CharField(max_length=30, blank=True, default='')
    customer_name = models.CharField(max_length=255, blank=True, default='')
    customer_email = models.EmailField(blank=True, default='')
    customer_gst_number = models.CharField(max_length=50, blank=True, default='')
    subtotal = models.DecimalField(max_digits=12, decimal_places=2)
    tax_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    discount_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    vip_card_uid = models.CharField(max_length=100, blank=True, default='')
    vip_discount_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    split_cash_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    split_upi_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    total_amount = models.DecimalField(max_digits=12, decimal_places=2)
    payment_method = models.CharField(max_length=50, choices=PAYMENT_CHOICES, default=PAYMENT_CASH)
    amount_paid = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    balance_due = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    initial_payment_method = models.CharField(max_length=50, blank=True, default='')
    is_fully_paid = models.BooleanField(default=True, db_index=True)
    change_returned = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default=STATUS_COMPLETED, db_index=True)
    return_reference = models.CharField(max_length=64, blank=True, default='')
    is_exchange = models.BooleanField(default=False, db_index=True)
    return_total_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    exchange_purchase_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    net_payable_amount = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    notes = models.TextField(blank=True, default='')
    register_shift = models.ForeignKey(
        FragmanDailyRegisterShift,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='orders',
    )
    is_edited_bill = models.BooleanField(default=False, db_index=True)
    edited_from = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='edited_versions')
    edited_from_invoice = models.CharField(max_length=64, blank=True, default='')
    is_superseded = models.BooleanField(default=False, db_index=True)
    superseded_by = models.ForeignKey('self', on_delete=models.SET_NULL, null=True, blank=True, related_name='supersedes')
    created_at = models.DateTimeField(default=timezone.now, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at', '-id']

    def __str__(self):
        return f"{self.invoice_number} - ₹{self.total_amount}"


class FragmanSaleOrderItem(models.Model):
    sale_order = models.ForeignKey(FragmanSaleOrder, on_delete=models.CASCADE, related_name='items')
    product = models.ForeignKey(FragmanProduct, on_delete=models.SET_NULL, null=True, blank=True, related_name='sale_items')
    preset = models.ForeignKey(FragmanPerfumePreset, on_delete=models.SET_NULL, null=True, blank=True, related_name='sale_items')
    batch = models.ForeignKey(FragmanProductionBatch, on_delete=models.SET_NULL, null=True, blank=True, related_name='sale_items')
    item_name = models.CharField(max_length=255)
    item_uid = models.CharField(max_length=64, blank=True, default='')
    preset_name_snapshot = models.CharField(max_length=255, blank=True, default='', db_index=True)
    bottle_size_ml_snapshot = models.DecimalField(max_digits=10, decimal_places=2, default=Decimal('50.00'))
    volume_deducted_ml = models.DecimalField(max_digits=12, decimal_places=3, default=Decimal('0.000'))
    batch_number_snapshot = models.CharField(max_length=64, blank=True, default='')
    batch_made_at_snapshot = models.DateTimeField(null=True, blank=True)
    unit_cost_price = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    unit_selling_price = models.DecimalField(max_digits=12, decimal_places=2)
    unit_mrp = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    quantity = models.PositiveIntegerField(default=1)
    returned_quantity = models.PositiveIntegerField(default=0)
    is_return = models.BooleanField(default=False, db_index=True)
    original_order_item_id = models.IntegerField(null=True, blank=True)
    total_price = models.DecimalField(max_digits=12, decimal_places=2)
    hsn_code_snapshot = models.CharField(max_length=16, blank=True, default='3303')
    hsn_gst_rate_snapshot = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)

    class Meta:
        ordering = ['id']


class FragmanOrderPaymentTransaction(models.Model):
    order = models.ForeignKey(FragmanSaleOrder, on_delete=models.CASCADE, related_name='payments')
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    payment_method = models.CharField(max_length=50, default='cash')
    collected_by_staff_id = models.CharField(max_length=64, blank=True, default='')
    collected_by_name = models.CharField(max_length=255, blank=True, default='Staff')
    transaction_reference = models.CharField(max_length=100, blank=True, default='')
    notes = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['created_at']


class FragmanSaleOrderEditLog(models.Model):
    sale_order = models.ForeignKey(FragmanSaleOrder, on_delete=models.CASCADE, related_name='edit_logs')
    edited_by_staff_id = models.CharField(max_length=64, blank=True, default='')
    edited_by_name = models.CharField(max_length=255, blank=True, default='')
    reason = models.TextField()
    changes_summary = models.JSONField(default=dict, blank=True)
    previous_snapshot = models.JSONField(default=dict, blank=True)
    new_snapshot = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at']


class FragmanCounterPayout(models.Model):
    CATEGORY_CHOICES = [
        ('stock_purchase', 'Raw Material / Stock Purchase'),
        ('freight_delivery', 'Freight & Courier / Transport'),
        ('store_maintenance', 'Store Repairs & Maintenance'),
        ('daily_expense', 'Tea & Daily Supplies / Refreshments'),
        ('utility_bill', 'Electricity / Internet / Utilities'),
        ('customer_refund', 'Customer Return / Bill Refund'),
        ('staff_salary_payout', 'Staff Salary / Wage Payout'),
        ('other', 'Other Counter Expense'),
    ]
    PAYMENT_CHOICES = [
        ('cash', 'Cash'),
        ('upi', 'UPI / Online QR'),
        ('card', 'Card'),
        ('bank_transfer', 'Bank Transfer / NEFT'),
        ('other', 'Other'),
    ]

    payout_number = models.CharField(max_length=64, unique=True, db_index=True)
    paid_by_staff_id = models.CharField(max_length=64, blank=True, default='')
    paid_by_name = models.CharField(max_length=255, default='Cashier')
    paid_to = models.CharField(max_length=255)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    payment_method = models.CharField(max_length=50, choices=PAYMENT_CHOICES, default='cash')
    category = models.CharField(max_length=50, choices=CATEGORY_CHOICES, default='stock_purchase')
    reason = models.TextField(blank=True, default='')
    receipt_number = models.CharField(max_length=100, blank=True, default='')
    paid_at = models.DateTimeField(default=timezone.now, db_index=True)
    register_shift = models.ForeignKey(FragmanDailyRegisterShift, on_delete=models.SET_NULL, null=True, blank=True, related_name='payouts')
    is_post_close = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-paid_at', '-created_at']

    def save(self, *args, **kwargs):
        if not self.payout_number:
            today_str = timezone.now().strftime('%Y%m%d')
            with transaction.atomic():
                seq = FragmanSequence.get_next_val(f'seq_FRG_PAY_{today_str}')
                self.payout_number = f"FRG-PAY-{today_str}-{seq:04d}"
        super().save(*args, **kwargs)


class FragmanOperatingExpense(models.Model):
    CATEGORY_CHOICES = [
        ('rent', 'Store Rent & Lease'),
        ('utilities', 'Electricity, Water & Utilities'),
        ('refreshments', 'Tea, Snacks & Daily Supplies'),
        ('repairs', 'Maintenance & Repairs'),
        ('logistics', 'Freight, Courier & Logistics'),
        ('marketing', 'Advertising & Marketing'),
        ('packaging', 'Packaging, Bottles & Stationery'),
        ('cleaning', 'Housekeeping & Cleaning'),
        ('software', 'Software, POS & Subscriptions'),
        ('tax_legal', 'Taxes, Licenses & Legal'),
        ('other', 'Other Operating Expense'),
    ]

    expense_number = models.CharField(max_length=64, unique=True, db_index=True)
    category = models.CharField(max_length=32, choices=CATEGORY_CHOICES, default='other')
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True, default='')
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    expense_date = models.DateField(default=timezone.localdate, db_index=True)
    payment_method = models.CharField(max_length=32, default='cash')
    payment_status = models.CharField(max_length=20, choices=[('paid', 'Paid'), ('pending', 'Pending')], default='paid')
    vendor_name = models.CharField(max_length=255, blank=True, default='')
    bill_reference = models.CharField(max_length=100, blank=True, default='')
    recorded_by_staff_id = models.CharField(max_length=64, blank=True, default='')
    recorded_by_name = models.CharField(max_length=255, blank=True, default='Owner')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-expense_date', '-created_at']

    def save(self, *args, **kwargs):
        if not self.expense_number:
            today_str = (self.expense_date or timezone.localdate()).strftime('%Y%m%d')
            with transaction.atomic():
                seq = FragmanSequence.get_next_val(f'seq_FRG_EXP_{today_str}')
                self.expense_number = f"FRG-EXP-{today_str}-{seq:04d}"
        super().save(*args, **kwargs)


class FragmanOwnerExpenseRecord(models.Model):
    record_number = models.CharField(max_length=64, unique=True, db_index=True)
    category = models.CharField(max_length=32, default='other')
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True, default='')
    vendor_name = models.CharField(max_length=255, blank=True, default='')
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    expense_date = models.DateField(default=timezone.localdate, db_index=True)
    payment_status = models.CharField(max_length=20, choices=[('paid', 'Paid'), ('pending', 'Pending')], default='paid')
    payment_method = models.CharField(max_length=32, default='cash')
    paid_at = models.DateTimeField(null=True, blank=True)
    recorded_by_name = models.CharField(max_length=255, blank=True, default='Owner')
    notes = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-expense_date', '-created_at']

    def save(self, *args, **kwargs):
        if not self.record_number:
            today_str = (self.expense_date or timezone.localdate()).strftime('%Y%m%d')
            with transaction.atomic():
                seq = FragmanSequence.get_next_val(f'seq_FRG_OEXP_{today_str}')
                self.record_number = f"FRG-OEXP-{today_str}-{seq:04d}"
        super().save(*args, **kwargs)


class FragmanExpenseAttachment(models.Model):
    owner_expense = models.ForeignKey(FragmanOwnerExpenseRecord, on_delete=models.CASCADE, related_name='attachments')
    file = models.FileField(upload_to='fragman_expense_attachments/')
    file_name = models.CharField(max_length=255, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)


class FragmanAuditLog(models.Model):
    """Unified chronological audit log for all Fragman inventory, sales, customer, finance & settings changes."""
    module = models.CharField(max_length=40, db_index=True)
    action = models.CharField(max_length=40, db_index=True)
    entity_type = models.CharField(max_length=80, blank=True, default='')
    entity_id = models.CharField(max_length=64, blank=True, default='')
    entity_ref = models.CharField(max_length=120, blank=True, default='', db_index=True)
    summary = models.CharField(max_length=500, blank=True, default='')
    before_data = models.JSONField(default=dict, blank=True)
    after_data = models.JSONField(default=dict, blank=True)
    reason = models.TextField(blank=True, default='')
    performed_by_staff_id = models.CharField(max_length=64, blank=True, default='')
    performed_by_name = models.CharField(max_length=255, blank=True, default='System')
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ['-created_at', '-id']
        verbose_name = 'Fragman Audit Log'
        verbose_name_plural = 'Fragman Audit Logs'

    def __str__(self):
        return f"[{self.module}:{self.action}] {self.entity_ref} by {self.performed_by_name}"

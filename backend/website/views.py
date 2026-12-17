import hmac
import logging
import os
import random
import re
import secrets
import string
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.contrib.auth.hashers import check_password as django_check_password, make_password
from django.contrib.auth.password_validation import CommonPasswordValidator
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.utils import timezone
from django.shortcuts import get_object_or_404

from rest_framework import status
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.pagination import PageNumberPagination
from rest_framework.exceptions import ValidationError as DRFValidationError

from delivery.permissions import CanManageDelivery
from delivery.services import (
    deduct_order_stock,
    initialize_shipment_for_order,
    reject_or_cancel_shipment,
)
from inventory.models import Item, Category, Customer as POSCustomer
from inventory.whatsapp_service import load_whatsapp_env_settings, send_whatsapp_otp
from .models import (
    Customer,
    CustomerOTP,
    CustomerSession,
    OTPRateLimitBucket,
    PasswordActionToken,
    WebsiteOrder,
    WebsiteOrderItem,
    compute_otp_hmac,
)
from .serializers import (
    PublicItemSerializer,
    PublicCategorySerializer,
    CustomerSerializer,
    PublicOrderTrackingSerializer,
    WebsiteOrderSerializer,
)
from .meilisearch_service import get_meili_client, INDEX_NAME
from .shipping_service import calculate_weight_bracket, get_best_selling_items_within_weight

logger = logging.getLogger(__name__)


def generate_unique_code(prefix="", length=8):
    chars = string.ascii_uppercase + string.digits
    suffix = "".join(random.choices(chars, k=length))
    return f"{prefix}{suffix}"


def get_authenticated_customer(request):
    """
    Extracts Customer from 'Authorization: Bearer <token>' or 'X-Customer-Token' header.
    """
    auth_header = request.headers.get('Authorization', '')
    token = None
    if auth_header.startswith('Bearer '):
        token = auth_header.split(' ', 1)[1].strip()
    elif 'X-Customer-Token' in request.headers:
        token = request.headers.get('X-Customer-Token', '').strip()

    if not token:
        return None

    # 1. Check multi-device CustomerSession first
    try:
        session = CustomerSession.objects.select_related('customer').get(
            token=token,
            customer__is_active=True,
        )
        if session.is_valid():
            return session.customer
    except CustomerSession.DoesNotExist:
        pass

    # 2. Backward-compatible fallback to legacy Customer.auth_token
    try:
        customer = Customer.objects.get(auth_token=token, is_active=True)
        if customer.is_token_valid():
            return customer
    except Customer.DoesNotExist:
        pass
    return None


class StandardWebsitePagination(PageNumberPagination):
    page_size = 24
    page_size_query_param = 'page_size'
    max_page_size = 100


class ProductListView(APIView):
    """
    Public listing of products visible on the website (is_listed_on_website=True).
    Supports typo-tolerant search query ?q= via Meilisearch, category slug/id ?category=,
    min_price ?min_price=, max_price ?max_price=, and sort ?sort=.
    Falls back gracefully to database SQL search if Meilisearch is unavailable.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        search_query = (request.query_params.get('q') or request.query_params.get('search') or '').strip()
        min_price = request.query_params.get('min_price')
        max_price = request.query_params.get('max_price')
        category_param = request.query_params.get('category')
        subcategory_param = request.query_params.get('subcategory')
        in_stock = request.query_params.get('in_stock')
        sort = request.query_params.get('sort')

        meili_hit_ids = None

        # 1. Attempt Typo-Tolerant & Synonym search via Meilisearch when query or filters are present
        if search_query:
            try:
                client = get_meili_client()
                filter_rules = ["is_listed_on_website = true"]

                if in_stock in ['true', '1']:
                    filter_rules.append("in_stock = true")

                if min_price:
                    try:
                        filter_rules.append(f"price >= {float(min_price)}")
                    except ValueError:
                        pass

                if max_price:
                    try:
                        filter_rules.append(f"price <= {float(max_price)}")
                    except ValueError:
                        pass

                search_params = {
                    "limit": 100,
                    "attributesToSearchOn": ["name", "category_names", "subcategory_names"],
                    "rankingScoreThreshold": 0.5,
                    "filter": " AND ".join(filter_rules) if filter_rules else None,
                }

                if sort == 'price_asc':
                    search_params["sort"] = ["price:asc"]
                elif sort == 'price_desc':
                    search_params["sort"] = ["price:desc"]

                search_results = client.index(INDEX_NAME).search(search_query, search_params)
                meili_hit_ids = [hit['id'] for hit in search_results.get('hits', [])]
            except Exception as e:
                logger.warning(f"Meilisearch query failed, falling back to SQL: {e}")
                meili_hit_ids = None

        # 2. Build QuerySet
        queryset = Item.objects.filter(
            is_listed_on_website=True,
            weight__isnull=False,
            weight__gt=Decimal('0.00'),
            images__isnull=False
        ).prefetch_related(
            'images',
            'subcategories',
            'subcategories__category'
        ).select_related('store')

        if meili_hit_ids is not None:
            # Preserve Meilisearch ranked relevance order
            from django.db.models import Case, When
            preserved_order = Case(*[When(pk=pk, then=pos) for pos, pk in enumerate(meili_hit_ids)])
            queryset = queryset.filter(id__in=meili_hit_ids).order_by(preserved_order)
        elif search_query:
            # Fallback SQL search
            queryset = queryset.filter(
                Q(name__icontains=search_query) |
                Q(uid__icontains=search_query) |
                Q(description__icontains=search_query)
            )

        # Category filter (by ID or name)
        if category_param:
            if category_param.isdigit():
                queryset = queryset.filter(subcategories__category_id=int(category_param))
            else:
                queryset = queryset.filter(subcategories__category__name__iexact=category_param)

        # Subcategory filter
        if subcategory_param:
            if subcategory_param.isdigit():
                queryset = queryset.filter(subcategories__id=int(subcategory_param))
            else:
                queryset = queryset.filter(subcategories__name__iexact=subcategory_param)

        # Price Range Filters (when Meilisearch wasn't used or fallback)
        if meili_hit_ids is None:
            if min_price:
                try:
                    queryset = queryset.filter(selling_price__gte=Decimal(min_price))
                except Exception:
                    pass
            if max_price:
                try:
                    queryset = queryset.filter(selling_price__lte=Decimal(max_price))
                except Exception:
                    pass

        # In stock only (when Meilisearch wasn't used or fallback)
        if meili_hit_ids is None and in_stock in ['true', '1']:
            queryset = queryset.filter(quantity__gt=0)

        # Sorting (when Meilisearch rank wasn't applied)
        if meili_hit_ids is None or sort in ['price_asc', 'price_desc', 'name_asc']:
            if sort == 'price_asc':
                queryset = queryset.order_by('selling_price')
            elif sort == 'price_desc':
                queryset = queryset.order_by('-selling_price')
            elif sort == 'name_asc':
                queryset = queryset.order_by('name')
            elif meili_hit_ids is None:
                queryset = queryset.order_by('-created_at')

        queryset = queryset.distinct()

        paginator = StandardWebsitePagination()
        page = paginator.paginate_queryset(queryset, request)
        serializer = PublicItemSerializer(page, many=True, context={'request': request})
        return paginator.get_paginated_response(serializer.data)


class ProductDetailView(APIView):
    """
    Public endpoint for a single product by UID or primary ID.
    Strictly enforces that product must have images and valid weight to be accessible.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request, identifier):
        base_qs = Item.objects.filter(
            is_listed_on_website=True,
            weight__isnull=False,
            weight__gt=Decimal('0.00'),
            images__isnull=False
        ).distinct()

        item = None
        if identifier.isdigit():
            item = base_qs.filter(id=int(identifier)).first()
        if not item:
            item = base_qs.filter(uid__iexact=identifier).first()

        if not item:
            return Response(
                {'detail': 'Product not found or not eligible for e-commerce website (requires image and weight).'},
                status=status.HTTP_404_NOT_FOUND
            )

        serializer = PublicItemSerializer(item, context={'request': request})
        return Response(serializer.data)


class BestSellerProductsPublicListView(APIView):
    """
    Public storefront API returning the top best-selling products calculated from the last 30 days.
    Leverages the dashboard sales analytics logic (units sold / revenue over rolling 30 days).
    Limits to at most 25 products.
    Strictly enforces e-commerce rule: must have at least one image and valid weight (> 0).
    If a top selling item lacks an image or weight, it is skipped and the next best seller is selected.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        now = timezone.now()
        start_30d = (now - timedelta(days=30)).strftime('%Y-%m-%d')
        end_today = now.strftime('%Y-%m-%d')

        # Base eligible items queryset (strictly complete products only)
        eligible_items_qs = Item.objects.filter(
            is_listed_on_website=True,
            weight__isnull=False,
            weight__gt=Decimal('0.00'),
            images__isnull=False
        ).prefetch_related(
            'images',
            'subcategories',
            'subcategories__category'
        ).select_related('store').distinct()

        eligible_map = {item.id: item for item in eligible_items_qs}

        if not eligible_map:
            return Response([])

        from inventory.dashboard_services import get_dashboard_analytics

        # 1. Fetch rolling last 30 days dashboard sales analytics
        analytics = get_dashboard_analytics(start_date=start_30d, end_date=end_today)
        best_selling_data = analytics.get('best_selling_products', [])

        ordered_items = []
        seen_ids = set()

        # Iterate through best selling ranking. Incomplete products are automatically skipped.
        for record in best_selling_data:
            item_id = record.get('item_id')
            if item_id and item_id in eligible_map and item_id not in seen_ids:
                ordered_items.append(eligible_map[item_id])
                seen_ids.add(item_id)
                if len(ordered_items) >= 25:
                    break

        # 2. If rolling 30 days has fewer than 25 items, fill remaining slots with highest stock/most popular listed eligible items
        if len(ordered_items) < 25:
            for item in eligible_items_qs.order_by('-quantity', '-created_at'):
                if item.id not in seen_ids:
                    ordered_items.append(item)
                    seen_ids.add(item.id)
                    if len(ordered_items) >= 25:
                        break

        serializer = PublicItemSerializer(ordered_items[:25], many=True, context={'request': request})
        return Response(serializer.data)


class NewArrivalProductsPublicListView(APIView):
    """
    Public storefront API returning up to 25 recently added products (ordered by created_at DESC).
    Strictly enforces e-commerce rule: must have at least one image and valid weight (> 0).
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        from django.db.models.functions import Coalesce
        queryset = Item.objects.filter(
            is_listed_on_website=True,
            weight__isnull=False,
            weight__gt=Decimal('0.00'),
            images__isnull=False
        ).prefetch_related(
            'images',
            'subcategories',
            'subcategories__category'
        ).select_related('store').annotate(
            effective_arrival_date=Coalesce('listed_on_website_at', 'created_at')
        ).order_by('-effective_arrival_date', '-id').distinct()[:25]

        serializer = PublicItemSerializer(queryset, many=True, context={'request': request})
        return Response(serializer.data)



class CategoryListView(APIView):
    """
    Public listing of parent categories that have online-listed items.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        online_only = request.query_params.get('online_only', 'false').lower() in ('true', '1')
        if online_only:
            categories = Category.objects.filter(
                subcategories__items__is_listed_on_website=True,
                subcategories__items__weight__isnull=False,
                subcategories__items__weight__gt=Decimal('0.00'),
                subcategories__items__images__isnull=False
            ).distinct().prefetch_related('subcategories')
        else:
            categories = Category.objects.all().prefetch_related('subcategories')

        serializer = PublicCategorySerializer(categories, many=True)
        return Response(serializer.data)


class TrendingSearchesPublicListView(APIView):
    """
    Public storefront API returning trending search terms derived from:
    1. Top selling website items from sales orders
    2. Active popular subcategories with website items
    3. Promoted or featured website items
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        from inventory.models import SaleOrderItem, SubCategory
        from django.db.models import Sum

        terms = []
        seen = set()

        # 1. Terms from top-selling website products
        top_sales = SaleOrderItem.objects.filter(
            item__is_listed_on_website=True
        ).values('item__name').annotate(total_qty=Sum('quantity')).order_by('-total_qty')[:12]

        for s in top_sales:
            name = (s['item__name'] or '').strip()
            # Keep names reasonably concise for clean search pills
            if name and len(name) <= 30 and name.lower() not in seen:
                terms.append(name)
                seen.add(name.lower())

        # 2. Add active website subcategory names
        subcats = SubCategory.objects.filter(
            items__is_listed_on_website=True
        ).distinct().values_list('name', flat=True)[:10]

        for sc in subcats:
            sc = (sc or '').strip()
            if sc and sc.lower() not in seen:
                terms.append(sc)
                seen.add(sc.lower())

        # 3. Add website listed items if we still need more suggestions
        if len(terms) < 6:
            items = Item.objects.filter(
                is_listed_on_website=True
            ).values_list('name', flat=True)[:10]
            for it in items:
                it = (it or '').strip()
                if it and len(it) <= 30 and it.lower() not in seen:
                    terms.append(it)
                    seen.add(it.lower())

        # Fallback defaults if inventory has no items listed
        defaults = [
            "Cookware",
            "Water Bottle",
            "Coffee Mug",
            "Backpack",
            "Sunglasses",
            "Audio",
        ]
        for d in defaults:
            if len(terms) >= 8:
                break
            if d.lower() not in seen:
                terms.append(d)
                seen.add(d.lower())

        return Response(terms[:8])



def _normalize_indian_mobile(raw_mobile: str) -> str:
    """Normalizes input to a 10-digit Indian mobile number, or returns empty string if invalid."""
    digits = re.sub(r'\D', '', str(raw_mobile or ''))
    if len(digits) == 12 and digits.startswith('91'):
        digits = digits[2:]
    elif len(digits) == 11 and digits.startswith('0'):
        digits = digits[1:]
    if re.fullmatch(r'[6-9]\d{9}', digits):
        return digits
    return ''


def _get_trusted_client_ip(request) -> str:
    """Extracts client IP, trusting X-Client-IP only when INTERNAL_PROXY_SECRET matches."""
    proxy_secret = os.getenv('INTERNAL_PROXY_SECRET', '')
    provided_secret = request.headers.get('X-Internal-Secret', '')
    if proxy_secret and provided_secret and hmac.compare_digest(proxy_secret, provided_secret):
        forwarded_ip = request.headers.get('X-Client-IP', '').strip()
        if forwarded_ip:
            return forwarded_ip.split(',')[0].strip()[:64]
    return (request.META.get('REMOTE_ADDR') or 'unknown')[:64]


def _get_or_create_bucket_locked(key: str, default_window: timedelta) -> OTPRateLimitBucket:
    """Fetches an OTPRateLimitBucket row with row-level lock, creating it safely on contention."""
    now = timezone.now()
    try:
        return OTPRateLimitBucket.objects.select_for_update().get(key=key)
    except OTPRateLimitBucket.DoesNotExist:
        try:
            with transaction.atomic():
                OTPRateLimitBucket.objects.create(
                    key=key,
                    count=0,
                    window_expires_at=now + default_window,
                )
        except IntegrityError:
            pass
        return OTPRateLimitBucket.objects.select_for_update().get(key=key)


def _check_and_reserve_otp_limits(mobile: str, client_ip: str, limits: dict):
    """
    Atomically checks per-IP limit, separate daily OTP quota, per-phone hourly limit,
    and per-phone cooldown lock using DB row locks (shared across all Gunicorn workers).
    Returns (allowed: bool, retry_after_seconds: int, error_message: str).
    """
    now = timezone.now()
    cooldown_sec = limits['otp_cooldown']
    max_daily_otps = limits['max_daily_otps']
    max_phone_hour = limits['max_otps_per_phone_hour']
    max_ip_10m = int(os.getenv('OTP_MAX_PER_IP_10MIN', 10))
    today_str = timezone.localtime(now).strftime('%Y-%m-%d')

    with transaction.atomic():
        # 1. Per-phone cooldown check & atomic reservation
        cooldown_bucket = _get_or_create_bucket_locked(
            f"cooldown:{mobile}",
            timedelta(seconds=cooldown_sec),
        )
        if cooldown_bucket.locked_until and cooldown_bucket.locked_until > now:
            remaining = max(1, int((cooldown_bucket.locked_until - now).total_seconds()))
            return (
                False,
                remaining,
                f"Please wait {remaining} seconds before requesting another WhatsApp code.",
            )

        # 2. Per-IP 10-minute throttle
        ip_bucket = _get_or_create_bucket_locked(f"ip:{client_ip}", timedelta(minutes=10))
        if ip_bucket.window_expires_at <= now:
            ip_bucket.count = 0
            ip_bucket.window_expires_at = now + timedelta(minutes=10)
        if ip_bucket.count >= max_ip_10m:
            remaining = max(1, int((ip_bucket.window_expires_at - now).total_seconds()))
            return (
                False,
                remaining,
                "Too many OTP requests from this network. Please try again shortly.",
            )

        # 3. Per-phone hourly limit
        phone_bucket = _get_or_create_bucket_locked(f"phone_hr:{mobile}", timedelta(hours=1))
        if phone_bucket.window_expires_at <= now:
            phone_bucket.count = 0
            phone_bucket.window_expires_at = now + timedelta(hours=1)
        if phone_bucket.count >= max_phone_hour:
            remaining = max(1, int((phone_bucket.window_expires_at - now).total_seconds()))
            return (
                False,
                remaining,
                f"Too many verification codes requested for this number. Limit is {max_phone_hour} per hour.",
            )

        # 4. Separate daily OTP quota (isolated from POS/order invoice quota)
        daily_bucket = _get_or_create_bucket_locked(f"daily_otp:{today_str}", timedelta(hours=48))
        if daily_bucket.window_expires_at <= now:
            daily_bucket.count = 0
            daily_bucket.window_expires_at = now + timedelta(hours=48)
        if daily_bucket.count >= max_daily_otps:
            return (
                False,
                3600,
                "Daily OTP dispatch limit reached. Please contact Store Help Desk for assistance.",
            )

        # Reserve all counters and cooldown lock atomically before Meta API call
        cooldown_bucket.locked_until = now + timedelta(seconds=cooldown_sec)
        cooldown_bucket.window_expires_at = now + timedelta(seconds=cooldown_sec)
        cooldown_bucket.save(update_fields=['locked_until', 'window_expires_at', 'updated_at'])

        ip_bucket.count += 1
        ip_bucket.save(update_fields=['count', 'window_expires_at', 'updated_at'])

        phone_bucket.count += 1
        phone_bucket.save(update_fields=['count', 'window_expires_at', 'updated_at'])

        daily_bucket.count += 1
        daily_bucket.save(update_fields=['count', 'window_expires_at', 'updated_at'])

    return True, cooldown_sec, ""


def _release_otp_cooldown(mobile: str):
    """Releases per-phone cooldown reservation after a clear non-timeout Meta API failure."""
    with transaction.atomic():
        OTPRateLimitBucket.objects.filter(key=f"cooldown:{mobile}").update(locked_until=None)


_DUMMY_PASSWORD_HASH = make_password("wondersale_timing_shield_#9!")
_COMMON_PW_VALIDATOR = CommonPasswordValidator()


def _validate_customer_password(raw_password: str, mobile: str = "") -> str:
    """
    Validates customer password policy: 8-128 chars, at least 1 letter and 1 digit,
    not equal to mobile number, and not a common password.
    Returns empty string if valid, or a clear error message.
    """
    if not isinstance(raw_password, str) or len(raw_password) < 8:
        return "Password must be at least 8 characters long."
    if len(raw_password) > 128:
        return "Password must be 128 characters or fewer."
    if not re.search(r'[A-Za-z]', raw_password) or not re.search(r'\d', raw_password):
        return "Password must contain at least one letter and one number."
    if mobile and mobile in raw_password:
        return "Password cannot contain your mobile number."
    try:
        _COMMON_PW_VALIDATOR.validate(raw_password)
    except DjangoValidationError:
        return "This password is too common. Please choose a stronger password."
    return ""


def _check_login_rate_limits(mobile: str, client_ip: str):
    """Checks per-mobile and per-IP failed password login lockouts."""
    now = timezone.now()
    with transaction.atomic():
        phone_bucket = _get_or_create_bucket_locked(f"login_fail_phone:{mobile}", timedelta(minutes=15))
        if phone_bucket.locked_until and phone_bucket.locked_until > now:
            remaining = max(1, int((phone_bucket.locked_until - now).total_seconds()))
            return False, remaining, "Too many failed login attempts. Try again later or use Forgot Password."

        ip_bucket = _get_or_create_bucket_locked(f"login_fail_ip:{client_ip}", timedelta(minutes=15))
        if ip_bucket.window_expires_at <= now:
            ip_bucket.count = 0
            ip_bucket.window_expires_at = now + timedelta(minutes=15)
            ip_bucket.save(update_fields=['count', 'window_expires_at', 'updated_at'])
        if ip_bucket.count >= 20:
            remaining = max(1, int((ip_bucket.window_expires_at - now).total_seconds()))
            return False, remaining, "Too many login attempts from this network. Please wait and try again."
    return True, 0, ""


def _record_login_failure(mobile: str, client_ip: str, record_phone: bool = True):
    """Increments failed login counters; locks mobile after 5 consecutive failures."""
    now = timezone.now()
    max_fails = 5
    lock_minutes = 15
    with transaction.atomic():
        ip_bucket = _get_or_create_bucket_locked(f"login_fail_ip:{client_ip}", timedelta(minutes=15))
        if ip_bucket.window_expires_at <= now:
            ip_bucket.count = 0
            ip_bucket.window_expires_at = now + timedelta(minutes=15)
        ip_bucket.count += 1
        ip_bucket.save(update_fields=['count', 'window_expires_at', 'updated_at'])

        if not record_phone:
            return False, 0

        phone_bucket = _get_or_create_bucket_locked(f"login_fail_phone:{mobile}", timedelta(minutes=lock_minutes))
        if phone_bucket.window_expires_at <= now:
            phone_bucket.count = 0
            phone_bucket.locked_until = None
            phone_bucket.window_expires_at = now + timedelta(minutes=lock_minutes)
        phone_bucket.count += 1
        if phone_bucket.count >= max_fails:
            phone_bucket.locked_until = now + timedelta(minutes=lock_minutes)
            phone_bucket.save(update_fields=['count', 'locked_until', 'window_expires_at', 'updated_at'])
            return True, lock_minutes * 60
        phone_bucket.save(update_fields=['count', 'window_expires_at', 'updated_at'])
        return False, max_fails - phone_bucket.count


def _clear_login_failures(mobile: str):
    OTPRateLimitBucket.objects.filter(key=f"login_fail_phone:{mobile}").update(
        count=0,
        locked_until=None,
    )


class OTPRequestView(APIView):
    """
    Request a 6-digit OTP via Meta WhatsApp Cloud API for registration or password reset.
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        mobile = _normalize_indian_mobile(request.data.get('mobile', ''))
        purpose = str(request.data.get('purpose', 'register')).strip().lower()
        if purpose not in ('register', 'reset'):
            return Response(
                {'detail': 'Invalid OTP purpose.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if not mobile:
            return Response(
                {'detail': 'Please provide a valid 10-digit Indian mobile number.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        existing_customer = Customer.objects.filter(mobile=mobile).first()
        if purpose == 'register' and existing_customer and existing_customer.has_usable_password():
            return Response(
                {
                    'detail': 'An account with this mobile number already exists. Please sign in with your password.',
                    'account_exists': True,
                },
                status=status.HTTP_409_CONFLICT,
            )
        if purpose == 'reset' and (not existing_customer or not existing_customer.is_active):
            return Response(
                {
                    'detail': 'No account found with this mobile number. Please create a new account.',
                    'account_not_found': True,
                },
                status=status.HTTP_404_NOT_FOUND,
            )

        limits = load_whatsapp_env_settings()
        client_ip = _get_trusted_client_ip(request)

        # 1. Check & reserve limits atomically BEFORE creating or invalidating any OTP
        allowed, retry_after, reject_msg = _check_and_reserve_otp_limits(mobile, client_ip, limits)
        if not allowed:
            return Response(
                {'detail': reject_msg, 'retry_after': retry_after},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
                headers={'Retry-After': str(retry_after)},
            )

        expiry_seconds = limits['otp_expiry_seconds']
        cooldown_seconds = limits['otp_cooldown']
        dev_bypass = settings.DEBUG and os.getenv('OTP_DEV_BYPASS_ENABLED', 'False').lower() == 'true'

        raw_code = f"{secrets.randbelow(1000000):06d}"
        otp_row = CustomerOTP.objects.create(
            mobile=mobile,
            purpose=purpose,
            code=compute_otp_hmac(mobile, raw_code),
            expires_at=timezone.now() + timedelta(seconds=expiry_seconds),
        )

        # Dev-only mode without Meta credentials
        if dev_bypass and (not limits['phone_id'] or not limits['access_token']):
            CustomerOTP.objects.filter(
                mobile=mobile,
                purpose=purpose,
                is_used=False,
            ).exclude(pk=otp_row.pk).update(is_used=True)
            return Response({
                'message': 'Development OTP generated (WhatsApp API bypassed in DEBUG mode).',
                'mobile': mobile,
                'purpose': purpose,
                'expires_in_seconds': expiry_seconds,
                'cooldown_seconds': cooldown_seconds,
                'channel': 'whatsapp',
                'dev_otp': raw_code,
            })

        # 2. Dispatch via Meta WhatsApp Cloud API
        dispatch_status, res_data, err_msg = send_whatsapp_otp(
            mobile,
            raw_code,
            ttl_seconds=expiry_seconds,
        )

        if dispatch_status == 'sent':
            msg_id = ''
            messages = res_data.get('messages') or []
            if messages and isinstance(messages[0], dict):
                msg_id = messages[0].get('id', '')
            if msg_id:
                otp_row.provider_message_id = msg_id
                otp_row.save(update_fields=['provider_message_id'])

            # Retire older active codes for same mobile+purpose ONLY after Meta accepts the new one
            CustomerOTP.objects.filter(
                mobile=mobile,
                purpose=purpose,
                is_used=False,
            ).exclude(pk=otp_row.pk).update(is_used=True)

            payload = {
                'message': 'Verification code requested on WhatsApp.',
                'mobile': mobile,
                'purpose': purpose,
                'expires_in_seconds': expiry_seconds,
                'cooldown_seconds': cooldown_seconds,
                'channel': 'whatsapp',
            }
            if dev_bypass:
                payload['dev_otp'] = raw_code
            return Response(payload)

        if dispatch_status == 'timeout':
            return Response({
                'message': 'WhatsApp request timed out; your verification code may still arrive shortly.',
                'mobile': mobile,
                'purpose': purpose,
                'expires_in_seconds': expiry_seconds,
                'cooldown_seconds': cooldown_seconds,
                'channel': 'whatsapp',
                'delivery_uncertain': True,
            })

        # Clear Meta failure: mark the new row used and release cooldown so user can retry
        otp_row.is_used = True
        otp_row.save(update_fields=['is_used'])
        _release_otp_cooldown(mobile)
        return Response(
            {'detail': err_msg or 'Failed to send verification code via WhatsApp. Please try again.'},
            status=status.HTTP_502_BAD_GATEWAY,
        )


class OTPVerifyView(APIView):
    """
    Verify 6-digit WhatsApp OTP and issue a single-use PasswordActionToken
    so the customer can create or reset their password.
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        mobile = _normalize_indian_mobile(request.data.get('mobile', ''))
        code = str(request.data.get('code', '')).strip()
        purpose = str(request.data.get('purpose', 'register')).strip().lower()

        if purpose not in ('register', 'reset'):
            return Response(
                {'detail': 'Invalid OTP purpose.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if not mobile or not re.fullmatch(r'\d{6}', code):
            return Response(
                {'detail': 'Valid 10-digit mobile number and 6-digit OTP code are required.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        limits = load_whatsapp_env_settings()
        max_attempts = limits['otp_max_attempts']
        dev_bypass = settings.DEBUG and os.getenv('OTP_DEV_BYPASS_ENABLED', 'False').lower() == 'true'
        now = timezone.now()

        otp_record = CustomerOTP.objects.filter(
            mobile=mobile,
            purpose=purpose,
            is_used=False,
            expires_at__gte=now,
        ).order_by('-created_at').first()

        verified = False
        if otp_record:
            expected_hmac = compute_otp_hmac(mobile, code)
            if hmac.compare_digest(otp_record.code, expected_hmac):
                updated = CustomerOTP.objects.filter(
                    pk=otp_record.pk,
                    is_used=False,
                    expires_at__gte=timezone.now(),
                ).update(is_used=True)
                if updated == 1:
                    verified = True
            else:
                CustomerOTP.objects.filter(pk=otp_record.pk, is_used=False).update(
                    attempts=F('attempts') + 1
                )
                otp_record.refresh_from_db(fields=['attempts', 'is_used'])
                if otp_record.attempts >= max_attempts:
                    CustomerOTP.objects.filter(pk=otp_record.pk, is_used=False).update(is_used=True)
                    return Response(
                        {'detail': 'Too many invalid attempts. Please request a new WhatsApp code.'},
                        status=status.HTTP_429_TOO_MANY_REQUESTS,
                    )
                remaining = max_attempts - otp_record.attempts
                return Response(
                    {'detail': f'Invalid OTP code. {remaining} attempt(s) remaining.'},
                    status=status.HTTP_401_UNAUTHORIZED,
                )

        if not verified and not (dev_bypass and code == '123456'):
            return Response(
                {'detail': 'Invalid or expired OTP code.'},
                status=status.HTTP_401_UNAUTHORIZED
            )

        action_token = PasswordActionToken.issue(mobile=mobile, purpose=purpose, ttl_minutes=10)
        return Response({
            'message': 'OTP verified. Please set your password.',
            'mobile': mobile,
            'purpose': purpose,
            'action_token': action_token,
        })


class CustomerPasswordSetView(APIView):
    """
    Creates a new customer account (or completes password setup for a legacy OTP customer)
    after WhatsApp OTP verification.
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        mobile = _normalize_indian_mobile(request.data.get('mobile', ''))
        action_token = str(request.data.get('action_token', '')).strip()
        password = request.data.get('password', '')
        confirm_password = request.data.get('confirm_password', '')
        name = str(request.data.get('name', '')).strip()[:255]

        if not mobile or not action_token:
            return Response(
                {'detail': 'Mobile number and verification token are required.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if password != confirm_password:
            return Response(
                {'detail': 'Passwords do not match.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        pw_error = _validate_customer_password(password, mobile=mobile)
        if pw_error:
            return Response({'detail': pw_error}, status=status.HTTP_400_BAD_REQUEST)

        existing = Customer.objects.filter(mobile=mobile).first()
        if existing and existing.has_usable_password():
            return Response(
                {'detail': 'An account with this mobile number already exists. Please sign in.'},
                status=status.HTTP_409_CONFLICT,
            )

        with transaction.atomic():
            if not PasswordActionToken.consume(action_token, mobile, 'register'):
                return Response(
                    {'detail': 'Verification session expired or invalid. Please verify OTP again.'},
                    status=status.HTTP_401_UNAUTHORIZED,
                )

            customer, _ = Customer.objects.get_or_create(
                mobile=mobile,
                defaults={'name': name, 'is_active': True},
            )
            if name and not customer.name:
                customer.name = name
            customer.set_password(password)
            if not customer.linked_pos_customer:
                pos_cust = POSCustomer.objects.filter(phone__icontains=mobile).first()
                if pos_cust:
                    customer.linked_pos_customer = pos_cust
            customer.save()

            token = CustomerSession.issue(customer)

        return Response({
            'message': 'Account created successfully.',
            'token': token,
            'customer': CustomerSerializer(customer).data,
        }, status=status.HTTP_201_CREATED)


class CustomerPasswordResetView(APIView):
    """
    Resets an existing customer's password after Forgot Password WhatsApp OTP verification,
    logging out all other active devices before issuing a fresh session.
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        mobile = _normalize_indian_mobile(request.data.get('mobile', ''))
        action_token = str(request.data.get('action_token', '')).strip()
        password = request.data.get('password', '')
        confirm_password = request.data.get('confirm_password', '')

        if not mobile or not action_token:
            return Response(
                {'detail': 'Mobile number and verification token are required.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if password != confirm_password:
            return Response(
                {'detail': 'Passwords do not match.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        pw_error = _validate_customer_password(password, mobile=mobile)
        if pw_error:
            return Response({'detail': pw_error}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            if not PasswordActionToken.consume(action_token, mobile, 'reset'):
                return Response(
                    {'detail': 'Reset session expired or invalid. Please verify OTP again.'},
                    status=status.HTTP_401_UNAUTHORIZED,
                )

            customer = Customer.objects.filter(mobile=mobile, is_active=True).first()
            if not customer:
                return Response(
                    {'detail': 'Account not found.'},
                    status=status.HTTP_404_NOT_FOUND,
                )

            customer.set_password(password)
            customer.auth_token = None
            customer.token_expires_at = None
            customer.save(update_fields=['password_hash', 'password_set_at', 'auth_token', 'token_expires_at', 'updated_at'])

            # Log out all devices on password reset, then issue fresh session for current device
            customer.sessions.all().delete()
            token = CustomerSession.issue(customer)

        _clear_login_failures(mobile)

        return Response({
            'message': 'Password reset successfully. Signed out from all other devices.',
            'token': token,
            'customer': CustomerSerializer(customer).data,
        })


class CustomerPasswordLoginView(APIView):
    """
    Authenticates an existing customer using mobile number + password.
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        mobile = _normalize_indian_mobile(request.data.get('mobile', ''))
        password = request.data.get('password', '')

        if not mobile or not isinstance(password, str) or not password:
            return Response(
                {'detail': 'Valid 10-digit mobile number and password are required.'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        client_ip = _get_trusted_client_ip(request)
        allowed, retry_after, reject_msg = _check_login_rate_limits(mobile, client_ip)
        if not allowed:
            return Response(
                {'detail': reject_msg, 'retry_after': retry_after},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
                headers={'Retry-After': str(retry_after)},
            )

        customer = Customer.objects.filter(mobile=mobile, is_active=True).first()
        if not customer:
            django_check_password(password, _DUMMY_PASSWORD_HASH)
            _record_login_failure(mobile, client_ip, record_phone=False)
            return Response(
                {'detail': 'Invalid mobile number or password.'},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        if not customer.has_usable_password():
            django_check_password(password, _DUMMY_PASSWORD_HASH)
            return Response(
                {
                    'detail': 'No password set for this account yet. Please use Forgot Password to set one via WhatsApp.',
                    'password_not_set': True,
                },
                status=status.HTTP_403_FORBIDDEN,
            )

        if not customer.check_password(password):
            locked, value = _record_login_failure(mobile, client_ip, record_phone=True)
            if locked:
                return Response(
                    {
                        'detail': 'Too many failed login attempts. Try again in 15 minutes or use Forgot Password.',
                        'retry_after': value,
                    },
                    status=status.HTTP_429_TOO_MANY_REQUESTS,
                    headers={'Retry-After': str(value)},
                )
            return Response(
                {'detail': 'Invalid mobile number or password.'},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        _clear_login_failures(mobile)
        token = CustomerSession.issue(customer)
        return Response({
            'message': 'Logged in successfully.',
            'token': token,
            'customer': CustomerSerializer(customer).data,
        })


class OrderCreateView(APIView):
    """
    Place a new website order.
    Payload:
    {
      "items": [{"item_id": 1, "quantity": 2}],
      "delivery_address": {...},
      "payment_method": "COD",
      "mobile": "9876543210",
      "customer_name": "John Doe",
      "notes": ""
    }
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        customer = get_authenticated_customer(request)
        mobile = request.data.get('mobile') or (customer.mobile if customer else None)
        name = request.data.get('customer_name') or (customer.name if customer else "")

        if not customer:
            if not mobile or len(str(mobile)) < 10:
                return Response(
                    {'detail': 'Mobile number or login token required to place an order.'},
                    status=status.HTTP_400_BAD_REQUEST
                )
            clean_mobile = str(mobile).replace(' ', '').replace('-', '')
            customer, _ = Customer.objects.get_or_create(
                mobile=clean_mobile,
                defaults={'name': name or 'Customer'}
            )

        items_data = request.data.get('items', [])
        if not items_data or not isinstance(items_data, list):
            return Response(
                {'detail': 'Order must contain at least one item.'},
                status=status.HTTP_400_BAD_REQUEST
            )

        delivery_address = request.data.get('delivery_address', {})
        payment_method = request.data.get('payment_method', 'COD').upper()
        notes = request.data.get('notes', '')

        with transaction.atomic():
            order_number = generate_unique_code(prefix="WS-", length=8)
            tracking_id = generate_unique_code(prefix="TRK-", length=10)

            total_amount = Decimal('0.00')
            total_weight_grams = Decimal('0.00')
            order_items_to_create = []

            for entry in items_data:
                if not isinstance(entry, dict):
                    continue
                item_id = entry.get('item_id') or entry.get('id') or entry.get('variantId')
                slug = entry.get('slug')
                qty = int(entry.get('quantity', 1))
                if qty <= 0:
                    continue

                item = None
                if item_id is not None:
                    if str(item_id).isdigit():
                        item = Item.objects.select_for_update().filter(id=int(item_id), is_listed_on_website=True).first()
                    if not item:
                        item = Item.objects.select_for_update().filter(uid=str(item_id), is_listed_on_website=True).first()
                if not item and slug:
                    item = Item.objects.select_for_update().filter(uid=str(slug), is_listed_on_website=True).first()

                if not item:
                    return Response(
                        {'detail': f'Item ID/UID "{item_id or slug}" is not available on website.'},
                        status=status.HTTP_400_BAD_REQUEST
                    )

                if (item.quantity or 0) < qty:
                    return Response(
                        {'detail': f'Insufficient stock for "{item.name}". Available: {item.quantity or 0}, requested: {qty}.'},
                        status=status.HTTP_409_CONFLICT
                    )

                price = item.selling_price
                line_total = price * qty
                total_amount += line_total
                if item.weight and item.weight > Decimal('0.00'):
                    total_weight_grams += item.weight * qty

                order_items_to_create.append({
                    'item': item,
                    'item_name': item.name,
                    'item_uid': item.uid,
                    'quantity': qty,
                    'unit_price': price,
                    'total_price': line_total,
                })

            if not order_items_to_create:
                return Response(
                    {'detail': 'No valid items found in order.'},
                    status=status.HTTP_400_BAD_REQUEST
                )

            dest_pincode = str(delivery_address.get('pincode', '462001')) if isinstance(delivery_address, dict) else '462001'
            shipping_quote = calculate_weight_bracket(float(total_weight_grams), pincode=dest_pincode)
            shipping_fee_dec = Decimal(str(shipping_quote['shipping_fee'])).quantize(Decimal('0.01'))
            grand_total = total_amount + shipping_fee_dec if total_weight_grams > Decimal('0.00') else total_amount

            is_paid_method = payment_method in ('ONLINE', 'UPI', 'CARD', 'RAZORPAY', 'RAZORPAY_UPI', 'PREPAID')
            order = WebsiteOrder.objects.create(
                order_number=order_number,
                tracking_id=tracking_id,
                customer=customer,
                status='PENDING',
                total_amount=grand_total,
                shipping_fee=shipping_fee_dec,
                total_weight_grams=total_weight_grams.quantize(Decimal('0.01')),
                shipping_zone=shipping_quote['zone'],
                shipping_bracket_label=shipping_quote['bracket_label'],
                delivery_address=delivery_address,
                payment_method=payment_method,
                payment_status='PAID' if is_paid_method else 'PENDING',
                payment_id=str(request.data.get('payment_id', '') or '')[:100],
                notes=notes,
            )

            for oi in order_items_to_create:
                WebsiteOrderItem.objects.create(
                    order=order,
                    item=oi['item'],
                    item_name=oi['item_name'],
                    item_uid=oi['item_uid'],
                    quantity=oi['quantity'],
                    unit_price=oi['unit_price'],
                    total_price=oi['total_price'],
                )

            # Reserve inventory immediately so walk-in POS sales cannot oversell pending orders
            try:
                deduct_order_stock(order, staff_member=None)
            except DRFValidationError as stock_err:
                return Response(
                    {'detail': str(stock_err.detail[0] if isinstance(stock_err.detail, list) else stock_err.detail)},
                    status=status.HTTP_409_CONFLICT,
                )

            # Initialize shipment in AWAITING_APPROVAL — NEVER auto-books NimbusPost!
            initialize_shipment_for_order(order)

        order.refresh_from_db()
        serializer = PublicOrderTrackingSerializer(order)
        return Response({
            'message': 'Order received and is currently processing.',
            'order': serializer.data,
            'tracking_id': tracking_id,
        }, status=status.HTTP_201_CREATED)


class ShippingQuoteAndSuggestionsView(APIView):
    """
    Calculates NimbusPost weight-bracket shipping fee for a cart and returns
    top-selling in-stock products whose weight fits within the remaining bracket headroom.
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        pincode = str(request.data.get('pincode', '462001')).strip()
        items_data = request.data.get('items', [])
        try:
            limit = min(12, max(1, int(request.data.get('limit', 6))))
        except (TypeError, ValueError):
            limit = 6

        if not isinstance(items_data, list):
            items_data = []

        total_weight_grams = 0.0
        cart_item_ids = []

        for entry in items_data:
            if not isinstance(entry, dict):
                continue
            try:
                qty = max(0, int(entry.get('quantity', 1)))
            except (TypeError, ValueError):
                qty = 1
            if qty <= 0:
                continue

            item_id = entry.get('item_id') or entry.get('id')
            slug = entry.get('slug')
            item = None
            if item_id is not None:
                if str(item_id).isdigit():
                    item = Item.objects.filter(id=int(item_id), is_listed_on_website=True).first()
                if not item:
                    item = Item.objects.filter(uid=str(item_id), is_listed_on_website=True).first()
            if not item and slug:
                item = Item.objects.filter(uid=str(slug), is_listed_on_website=True).first()

            if item:
                cart_item_ids.append(item.id)
                if item.weight and item.weight > Decimal('0.00'):
                    total_weight_grams += float(item.weight) * qty
            else:
                try:
                    fallback_wt = float(entry.get('weight_grams', 0) or 0)
                    if fallback_wt > 0:
                        total_weight_grams += fallback_wt * qty
                except (TypeError, ValueError):
                    pass

        quote = calculate_weight_bracket(total_weight_grams, pincode=pincode)
        suggestions = get_best_selling_items_within_weight(
            max_weight_grams=quote['remaining_headroom_grams'],
            exclude_item_ids=cart_item_ids,
            limit=limit,
        )
        serialized_suggestions = PublicItemSerializer(
            suggestions,
            many=True,
            context={'request': request},
        ).data

        return Response({
            **quote,
            'suggestions': serialized_suggestions,
        })


class OrderTrackingView(APIView):
    """
    Public lookup by tracking_id or order_number.
    Masks internal pending-approval states as 'PROCESSING' until employee approval & booking succeed.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request, tracking_id):
        order = WebsiteOrder.objects.filter(
            Q(tracking_id__iexact=tracking_id) |
            Q(order_number__iexact=tracking_id)
        ).select_related('customer', 'delivery_shipment').prefetch_related(
            'items',
            'delivery_shipment__tracking_events',
        ).first()

        if not order:
            return Response(
                {'detail': 'Order not found with provided tracking identifier.'},
                status=status.HTTP_404_NOT_FOUND
            )

        serializer = PublicOrderTrackingSerializer(order)
        return Response(serializer.data)


# ------------------------------------------------------------------------------
# Management Endpoints for WonderSale OS Frontend
# ------------------------------------------------------------------------------

class WebsiteAdminOrdersView(APIView):
    """
    Internal OS view to list and filter online website orders.
    Requires authenticated staff with Website/Delivery module access.
    """
    permission_classes = [CanManageDelivery]

    def get(self, request):
        queryset = WebsiteOrder.objects.all().select_related(
            'customer',
            'store',
            'delivery_shipment',
            'delivery_shipment__warehouse',
        ).prefetch_related('items', 'customer').order_by('-created_at')

        status_filter = request.query_params.get('status')
        if status_filter:
            queryset = queryset.filter(status__iexact=status_filter)

        search = request.query_params.get('search')
        if search:
            queryset = queryset.filter(
                Q(order_number__icontains=search) |
                Q(tracking_id__icontains=search) |
                Q(customer__mobile__icontains=search) |
                Q(customer__name__icontains=search) |
                Q(delivery_shipment__awb_number__icontains=search) |
                Q(delivery_shipment__receipt_number__icontains=search)
            )

        paginator = StandardWebsitePagination()
        page = paginator.paginate_queryset(queryset, request)
        serializer = WebsiteOrderSerializer(page, many=True)
        return paginator.get_paginated_response(serializer.data)


class WebsiteAdminOrderDetailView(APIView):
    """
    Internal OS view to update order payment status or cancel an order.
    Approval & shipment booking must go through /api/delivery/shipments/<id>/approve/.
    """
    permission_classes = [CanManageDelivery]

    def patch(self, request, order_id):
        order = get_object_or_404(WebsiteOrder.objects.select_related('delivery_shipment'), id=order_id)
        new_status = request.data.get('status')
        if new_status:
            normalized = str(new_status).strip().upper()
            shipment = getattr(order, 'delivery_shipment', None)
            if normalized in ('CONFIRMED', 'SHIPPED', 'DELIVERED') and (not shipment or not shipment.is_booked_with_courier):
                return Response(
                    {
                        'detail': 'Direct status bypass is disabled. Please approve and book the delivery shipment first.',
                        'requires_delivery_approval': True,
                    },
                    status=status.HTTP_409_CONFLICT,
                )
            if normalized == 'CANCELLED' and shipment is not None:
                try:
                    reject_or_cancel_shipment(
                        shipment_id=shipment.id,
                        staff_member=request.staff_member,
                        reason=str(request.data.get('reason', '') or 'Cancelled from Order Management'),
                    )
                    order.refresh_from_db()
                except Exception as exc:
                    return Response({'detail': str(exc)}, status=status.HTTP_409_CONFLICT)
            else:
                order.status = normalized

        payment_status = request.data.get('payment_status')
        if payment_status:
            order.payment_status = str(payment_status).strip().upper()

        order.save()
        serializer = WebsiteOrderSerializer(order)
        return Response(serializer.data)


class WebsiteAdminStatsView(APIView):
    """
    Summary stats for OS Website Management App.
    """
    permission_classes = [CanManageDelivery]

    def get(self, request):
        from delivery.models import DeliveryShipment

        listed_count = Item.objects.filter(is_listed_on_website=True).count()
        total_orders = WebsiteOrder.objects.count()
        pending_orders = WebsiteOrder.objects.filter(status='PENDING').count()
        pending_approval_orders = DeliveryShipment.objects.filter(
            approval_status=DeliveryShipment.APPROVAL_PENDING
        ).count()
        confirmed_orders = WebsiteOrder.objects.filter(status='CONFIRMED').count()
        shipped_orders = WebsiteOrder.objects.filter(status='SHIPPED').count()
        delivered_orders = WebsiteOrder.objects.filter(status='DELIVERED').count()

        delivered_qs = WebsiteOrder.objects.filter(status='DELIVERED')
        total_revenue = sum(order.total_amount for order in delivered_qs) if delivered_qs.exists() else Decimal('0.00')

        return Response({
            'total_listed_items': listed_count,
            'total_orders': total_orders,
            'pending_orders': pending_orders,
            'pending_approval_orders': pending_approval_orders,
            'confirmed_orders': confirmed_orders,
            'shipped_orders': shipped_orders,
            'delivered_orders': delivered_orders,
            'total_revenue': float(total_revenue),
        })


class HeroSlidePublicListView(APIView):
    """
    Public API returning active hero banner slides for the storefront home page.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        from .models import HeroSlide
        from .serializers import HeroSlideSerializer
        slides = HeroSlide.objects.filter(is_active=True).order_by('display_order', 'id')
        serializer = HeroSlideSerializer(slides, many=True)
        return Response(serializer.data)


class HeroSlideAdminListCreateView(APIView):
    """
    OS Admin API to list all slides (including inactive) and create new hero slides.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        from .models import HeroSlide
        from .serializers import HeroSlideSerializer
        slides = HeroSlide.objects.all().order_by('display_order', 'id')
        serializer = HeroSlideSerializer(slides, many=True)
        return Response(serializer.data)

    def post(self, request):
        from .serializers import HeroSlideSerializer
        serializer = HeroSlideSerializer(data=request.data)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class HeroSlideAdminDetailView(APIView):
    """
    OS Admin API to retrieve, update, reorder, or delete a specific hero slide.
    """
    authentication_classes = []
    permission_classes = []

    def get_object(self, slide_id):
        from .models import HeroSlide
        return get_object_or_404(HeroSlide, id=slide_id)

    def get(self, request, slide_id):
        from .serializers import HeroSlideSerializer
        slide = self.get_object(slide_id)
        serializer = HeroSlideSerializer(slide)
        return Response(serializer.data)

    def patch(self, request, slide_id):
        from .serializers import HeroSlideSerializer
        slide = self.get_object(slide_id)
        serializer = HeroSlideSerializer(slide, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def put(self, request, slide_id):
        from .serializers import HeroSlideSerializer
        slide = self.get_object(slide_id)
        serializer = HeroSlideSerializer(slide, data=request.data)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request, slide_id):
        slide = self.get_object(slide_id)
        slide.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class HeroSlideImageUploadView(APIView):
    """
    Upload an image for hero banner slides, converting it to WebP format.
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        uploaded_file = request.FILES.get('image') or request.FILES.get('file')
        if not uploaded_file:
            return Response({'error': 'No image file provided.'}, status=status.HTTP_400_BAD_REQUEST)

        from inventory.services import convert_image_to_webp
        import os
        import uuid
        from django.core.files.storage import default_storage

        try:
            webp_file = convert_image_to_webp(uploaded_file)
            filename = f"hero_slides/{uuid.uuid4().hex[:12]}.webp"
            saved_path = default_storage.save(filename, webp_file)
            full_url = request.build_absolute_uri(default_storage.url(saved_path))
            return Response({'image_url': full_url, 'path': saved_path})
        except Exception as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)


class ShopByCategoryCardPublicListView(APIView):
    """
    Public API returning active 'Shop By Category' cards for storefront home page.
    Automatically seeds default cards on first call if none exist.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        from .models import ShopByCategoryCard
        from .serializers import ShopByCategoryCardSerializer

        # Auto-seed initial 4 defaults if table is empty
        if not ShopByCategoryCard.objects.exists():
            default_cards = [
                {
                    "title": "Cookware & Dining",
                    "subtitle": "Non-stick, Pots & Bowls",
                    "badge": "Up to 60% Off",
                    "link_url": "/category/kitchen-appliances",
                    "image_url": "https://lh3.googleusercontent.com/aida-public/AB6AXuA9w2vUJKQkRNV1FUIkncrCapIM725jmL-G4rr-BgEIijGnUcOrUwaQD6BVKw5Wwm79xdLoqRaszlezpJ6H077FxVzakFF0vorXx2dP9LcnV_XTIB28W8uOjt7leYjhJLvPd3y6r6ILeVDWkiI1B_g4xcK5YTPfatiZw5jxpqIryrhTFz9qAfvAcSJDv6gx0qXKWohElzV1EN6zRF-LyYxA5jqnpUqI-QVPYQd3rEoKUgYoKnMiYvcR1Q",
                    "display_order": 1,
                    "is_active": True,
                },
                {
                    "title": "Smart Gadgets",
                    "subtitle": "Wearables & Audio",
                    "badge": "Min 40% Off",
                    "link_url": "/category/electronics-audio",
                    "image_url": "https://lh3.googleusercontent.com/aida-public/AB6AXuDmYpYYgOcAqx8zW2hmXeF5lgJgFB03SDzmr2JqIRTMHSAiVxdL6sT3FHPc0SksAwcHJpP7gU0ZIE0sIMBL09f5SMbTusBEsD9UiZ_RaP_5P011JBecJ5kiCwZhnDbXVDWDjNHAtCn89uJPFG_MLAisZbg6Mlwx1xvQ2lcL6SSVSFwjk6AQlMHafVHoReK5vHXJG1fBOmocUh8qif0vg8W-B4DNRIP5dYNbvzEfKB5QpWc2mjFGViG81g",
                    "display_order": 2,
                    "is_active": True,
                },
                {
                    "title": "Kids & Toys",
                    "subtitle": "STEM & Board Games",
                    "badge": "Under ₹499",
                    "link_url": "/category/toys-games",
                    "image_url": "https://lh3.googleusercontent.com/aida-public/AB6AXuD37ApjZxEPIH29J5O9A8EdaspEO4NB2MUkfTComCU8qol45FjqL0wKJQpVbJlIH-Ao1xen1ITW4rTgqN8enPGkxEj0C7jcuEenBanwxcoC5zwk7AUBvNQuCt8TwpV1TYPtnG5uaiZDnDyU7lfbFFoR4QKufOFTnE9-h2rwMZrDZivD0_3TXsBk1K7xGV3GANp_7XBbPBMEdK5nHFpScPwuwfLmT7lwXbP5a2Fu_nnKMzVCvgsRRJO87A",
                    "display_order": 3,
                    "is_active": True,
                },
                {
                    "title": "Eyewear & Style",
                    "subtitle": "UV400 Polarized",
                    "badge": "Buy 1 Get 1",
                    "link_url": "/category/sunglasses-accessories",
                    "image_url": "https://lh3.googleusercontent.com/aida-public/AB6AXuCN1i80jVIbv2fEfKtFphirGBNs7n1uTfhjkqSC55XNFR0q_EHw_Lcgemw4XRLroqdEzkHa5yVjBULXzb36Npq3ES7DbpDDjtx4LUqx4bEFvmBLIOgs_rcceU4dmH5xuuec1JEAPGiCm0IMPl0oroYkEVn4wgJNY2bcc7i5X1PO-p7lC1pQgLCGm9I-ZvVdxvDU4dKBQ9uPVTg-0weRw3nrORWDNlDCdpi8SDYR95X29Wys8m44hxsEVQ",
                    "display_order": 4,
                    "is_active": True,
                },
            ]
            for item in default_cards:
                ShopByCategoryCard.objects.create(**item)

        cards = ShopByCategoryCard.objects.filter(is_active=True).order_by('display_order', 'id')
        serializer = ShopByCategoryCardSerializer(cards, many=True)
        return Response(serializer.data)


class ShopByCategoryAdminListCreateView(APIView):
    """
    OS Admin API to list all Shop By Category cards and create new ones.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        from .models import ShopByCategoryCard
        from .serializers import ShopByCategoryCardSerializer
        cards = ShopByCategoryCard.objects.all().order_by('display_order', 'id')
        serializer = ShopByCategoryCardSerializer(cards, many=True)
        return Response(serializer.data)

    def post(self, request):
        from .serializers import ShopByCategoryCardSerializer
        serializer = ShopByCategoryCardSerializer(data=request.data)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class ShopByCategoryAdminDetailView(APIView):
    """
    OS Admin API to retrieve, edit, reorder, or delete a Shop By Category card.
    """
    authentication_classes = []
    permission_classes = []

    def get_object(self, card_id):
        from .models import ShopByCategoryCard
        return get_object_or_404(ShopByCategoryCard, id=card_id)

    def get(self, request, card_id):
        from .serializers import ShopByCategoryCardSerializer
        card = self.get_object(card_id)
        serializer = ShopByCategoryCardSerializer(card)
        return Response(serializer.data)

    def patch(self, request, card_id):
        from .serializers import ShopByCategoryCardSerializer
        card = self.get_object(card_id)
        serializer = ShopByCategoryCardSerializer(card, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def put(self, request, card_id):
        from .serializers import ShopByCategoryCardSerializer
        card = self.get_object(card_id)
        serializer = ShopByCategoryCardSerializer(card, data=request.data)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def delete(self, request, card_id):
        card = self.get_object(card_id)
        card.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ShopByCategoryImageUploadView(APIView):
    """
    Upload an image for 'Shop By Category' card, converting it to WebP format.
    """
    authentication_classes = []
    permission_classes = []

    def post(self, request):
        uploaded_file = request.FILES.get('image') or request.FILES.get('file')
        if not uploaded_file:
            return Response({'error': 'No image file provided.'}, status=status.HTTP_400_BAD_REQUEST)

        from inventory.services import convert_image_to_webp
        import uuid
        from django.core.files.storage import default_storage

        try:
            webp_file = convert_image_to_webp(uploaded_file)
            filename = f"shop_by_category/{uuid.uuid4().hex[:12]}.webp"
            saved_path = default_storage.save(filename, webp_file)
            full_url = request.build_absolute_uri(default_storage.url(saved_path))
            return Response({'image_url': full_url, 'path': saved_path})
        except Exception as e:
            return Response({'error': str(e)}, status=status.HTTP_400_BAD_REQUEST)



def sync_expired_deals():
    """
    Checks all active deals whose ends_at has elapsed, marks them inactive,
    and reverts item selling_price & mrp back to their original inventory prices.
    """
    from .models import DealOfTheDay
    expired_deals = DealOfTheDay.objects.filter(
        is_active=True,
        ends_at__isnull=False,
        ends_at__lte=timezone.now()
    ).select_related('item')

    for deal in expired_deals:
        try:
            deal.revert_item_prices()
            deal.is_active = False
            deal.save(update_fields=['is_active', 'updated_at'])
            logger.info(f"Auto-expired deal #{deal.id} for item '{deal.item.name}' and restored prices.")
        except Exception as err:
            logger.error(f"Error reverting prices for expired deal #{deal.id}: {err}")


class DealOfTheDayPublicListView(APIView):
    """
    Public storefront API returning active Deals of the Day (and auto-expiring stale ones).
    Only includes items that have an image and a valid weight (> 0).
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        sync_expired_deals()
        from .models import DealOfTheDay
        from .serializers import DealOfTheDaySerializer

        deals = DealOfTheDay.objects.filter(
            is_active=True,
            item__is_listed_on_website=True,
            item__weight__isnull=False,
            item__weight__gt=Decimal('0.00'),
            item__images__isnull=False
        ).select_related('item').prefetch_related('item__images').order_by('-created_at').distinct()

        serializer = DealOfTheDaySerializer(deals, many=True, context={'request': request})
        return Response(serializer.data)


class DealOfTheDayAdminListCreateView(APIView):
    """
    OS Admin API to list all deals and create new deals of the day.
    When a deal is created:
    - Verifies product completeness: must have at least one image and valid weight (> 0).
    - If incomplete, creation is rejected with an explanatory message.
    - Stores original_selling_price and original_mrp from current inventory Item.
    - Updates Item's selling_price and mrp in inventory immediately.
    - Calculates discount percentage automatically.
    """
    authentication_classes = []
    permission_classes = []

    def get(self, request):
        sync_expired_deals()
        from .models import DealOfTheDay
        from .serializers import DealOfTheDaySerializer

        deals = DealOfTheDay.objects.select_related('item').prefetch_related('item__images').order_by('-created_at')
        serializer = DealOfTheDaySerializer(deals, many=True, context={'request': request})
        return Response(serializer.data)

    def post(self, request):
        from .models import DealOfTheDay
        from .serializers import DealOfTheDaySerializer

        item_id = request.data.get('item') or request.data.get('item_id')
        if not item_id:
            return Response({'error': 'item (item_id) is required.'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            item = Item.objects.prefetch_related('images').get(id=item_id)
        except Item.DoesNotExist:
            return Response({'error': 'Item not found.'}, status=status.HTTP_404_NOT_FOUND)

        # STRICT VALIDATION: Must have image and weight to be added to deals / e-com site
        has_image = item.images.exists()
        has_weight = item.weight is not None and item.weight > Decimal('0.00')

        if not has_image or not has_weight:
            missing_parts = []
            if not has_image:
                missing_parts.append('at least one product image')
            if not has_weight:
                missing_parts.append('product weight in grams (> 0)')
            missing_desc = ' and '.join(missing_parts)
            return Response(
                {
                    'error': f"Cannot add this product to Deals of the Day: Incomplete product. It is missing {missing_desc}. Only products with an image and weight can be put on the e-commerce site.",
                    'is_incomplete': True,
                    'missing_requirements': ['image'] if not has_image else [] + (['weight'] if not has_weight else [])
                },
                status=status.HTTP_400_BAD_REQUEST
            )

        try:
            deal_selling_price = Decimal(str(request.data.get('deal_selling_price')))
            deal_mrp = Decimal(str(request.data.get('deal_mrp', item.mrp or item.selling_price)))
        except (ValueError, TypeError):
            return Response({'error': 'Valid deal_selling_price and deal_mrp are required.'}, status=status.HTTP_400_BAD_REQUEST)

        if deal_selling_price <= Decimal('0.00'):
            return Response({'error': 'Deal selling price must be greater than 0.'}, status=status.HTTP_400_BAD_REQUEST)

        if deal_mrp <= Decimal('0.00'):
            return Response({'error': 'Deal MRP must be greater than 0.'}, status=status.HTTP_400_BAD_REQUEST)

        ends_at = request.data.get('ends_at') or None
        custom_badge = request.data.get('custom_badge', '') or 'Deal of the Day'

        with transaction.atomic():
            # If an existing deal exists for this item, revert or update
            existing_deal = DealOfTheDay.objects.filter(item=item).first()
            if existing_deal:
                orig_sell = existing_deal.original_selling_price
                orig_mrp = existing_deal.original_mrp
                deal = existing_deal
                deal.deal_selling_price = deal_selling_price
                deal.deal_mrp = deal_mrp
                deal.discount_percentage = deal.calculate_discount()
                deal.ends_at = ends_at
                deal.is_active = True
                deal.custom_badge = custom_badge
                deal.save()
            else:
                orig_sell = item.selling_price
                orig_mrp = item.mrp or item.selling_price
                deal = DealOfTheDay(
                    item=item,
                    deal_selling_price=deal_selling_price,
                    deal_mrp=deal_mrp,
                    original_selling_price=orig_sell,
                    original_mrp=orig_mrp,
                    ends_at=ends_at,
                    is_active=True,
                    custom_badge=custom_badge,
                )
                deal.discount_percentage = deal.calculate_discount()
                deal.save()

            # Update item's inventory selling price and MRP directly
            item.selling_price = deal_selling_price
            item.mrp = deal_mrp
            # Also ensure item is published to website
            if not item.is_listed_on_website:
                item.is_listed_on_website = True
                item.save(update_fields=['selling_price', 'mrp', 'is_listed_on_website'])
            else:
                item.save(update_fields=['selling_price', 'mrp'])

        serializer = DealOfTheDaySerializer(deal, context={'request': request})
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class DealOfTheDayAdminDetailView(APIView):
    """
    OS Admin API to update, toggle, or delete a Deal of the Day.
    When updated:
    - Adjusts promotional selling_price and mrp in inventory.
    When deleted or marked inactive:
    - Automatically reverts item's selling_price and mrp in inventory back to original prices.
    """
    authentication_classes = []
    permission_classes = []

    def get_object(self, deal_id):
        from .models import DealOfTheDay
        return get_object_or_404(DealOfTheDay, id=deal_id)

    def get(self, request, deal_id):
        from .serializers import DealOfTheDaySerializer
        deal = self.get_object(deal_id)
        serializer = DealOfTheDaySerializer(deal, context={'request': request})
        return Response(serializer.data)

    def patch(self, request, deal_id):
        from .serializers import DealOfTheDaySerializer
        deal = self.get_object(deal_id)
        item = deal.item

        with transaction.atomic():
            if 'deal_selling_price' in request.data:
                deal.deal_selling_price = Decimal(str(request.data['deal_selling_price']))
            if 'deal_mrp' in request.data:
                deal.deal_mrp = Decimal(str(request.data['deal_mrp']))
            if 'ends_at' in request.data:
                deal.ends_at = request.data['ends_at'] or None
            if 'custom_badge' in request.data:
                deal.custom_badge = request.data['custom_badge']

            deal.discount_percentage = deal.calculate_discount()

            if 'is_active' in request.data:
                new_active = bool(request.data['is_active'])
                deal.is_active = new_active
                if not new_active:
                    deal.revert_item_prices()
                else:
                    item.selling_price = deal.deal_selling_price
                    item.mrp = deal.deal_mrp
                    item.save(update_fields=['selling_price', 'mrp'])
            else:
                if deal.is_active and not deal.is_expired():
                    item.selling_price = deal.deal_selling_price
                    item.mrp = deal.deal_mrp
                    item.save(update_fields=['selling_price', 'mrp'])

            deal.save()

        serializer = DealOfTheDaySerializer(deal, context={'request': request})
        return Response(serializer.data)

    def delete(self, request, deal_id):
        deal = self.get_object(deal_id)
        with transaction.atomic():
            # Revert item prices back to original inventory values
            deal.revert_item_prices()
            deal.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


/**
 * 动物订购运费和包装费
 * 日期: 2026-12-18
 *
 * 1. animal_prices 按品系 + 规格覆盖运费、包装费，空表示跟随全局默认
 * 2. animal_orders 记录下单时的运费、包装费快照，历史订单保持空
 * 3. system_configs 写入全局默认，各 50 元
 * 4. animal_orders.fee_adjusted 标记费用是否被管理员改过；已有快照和当前默认不同的标为已调价
 * 5. shipping_adjusted、packaging_adjusted 分别记录运费、包装费是否被改过，fee_adjusted 仍表示至少有一项被改过
 */

-- 1. animal_prices.shipping_fee / packaging_fee
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'animal_prices'
  AND COLUMN_NAME = 'shipping_fee';

SET @sql = IF(@exist = 0,
  'ALTER TABLE animal_prices
     ADD COLUMN shipping_fee DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''运费（元/单）。NULL 表示跟随全局默认'' AFTER price_note,
     ADD COLUMN packaging_fee DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''包装费（元/单）。NULL 表示跟随全局默认'' AFTER shipping_fee',
  'SELECT ''Fee columns already exist in animal_prices'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2. animal_orders.shipping_fee / packaging_fee
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'animal_orders'
  AND COLUMN_NAME = 'shipping_fee';

SET @sql = IF(@exist = 0,
  'ALTER TABLE animal_orders
     ADD COLUMN shipping_fee DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''运费快照（元/单）。NULL 表示历史订单未记录'' AFTER price_remark,
     ADD COLUMN packaging_fee DECIMAL(10,2) NULL DEFAULT NULL COMMENT ''包装费快照（元/单）。NULL 表示历史订单未记录'' AFTER shipping_fee',
  'SELECT ''Fee columns already exist in animal_orders'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3. 全局默认运费、包装费
INSERT INTO `system_configs` (`config_key`, `config_value`, `description`, `created_at`, `updated_at`)
SELECT 'animal_shipping_fee', '50', '动物订购默认运费（元/单）。品系和规格未单独设置时使用', NOW(), NOW()
FROM DUAL
WHERE NOT EXISTS (
  SELECT 1 FROM `system_configs` WHERE `config_key` = 'animal_shipping_fee'
);

INSERT INTO `system_configs` (`config_key`, `config_value`, `description`, `created_at`, `updated_at`)
SELECT 'animal_packaging_fee', '50', '动物订购默认包装费（元/单）。品系和规格未单独设置时使用', NOW(), NOW()
FROM DUAL
WHERE NOT EXISTS (
  SELECT 1 FROM `system_configs` WHERE `config_key` = 'animal_packaging_fee'
);

-- 4. animal_orders.fee_adjusted，并回填已有订单
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'animal_orders'
  AND COLUMN_NAME = 'fee_adjusted';

SET @sql = IF(@exist = 0,
  'ALTER TABLE animal_orders
     ADD COLUMN fee_adjusted TINYINT NOT NULL DEFAULT 0 COMMENT ''运费或包装费是否被管理员改过：0 否，1 是'' AFTER packaging_fee',
  'SELECT ''Column fee_adjusted already exists in animal_orders'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `animal_orders` o
LEFT JOIN `animal_prices` p
  ON p.variety_id = o.variety_id AND p.specification_id = o.specification_id
LEFT JOIN `system_configs` ship
  ON ship.config_key = 'animal_shipping_fee'
LEFT JOIN `system_configs` pack
  ON pack.config_key = 'animal_packaging_fee'
SET o.fee_adjusted = 1
WHERE (
    o.shipping_fee IS NOT NULL
    AND o.shipping_fee <> COALESCE(p.shipping_fee, CAST(ship.config_value AS DECIMAL(10,2)), 50.00)
  )
  OR (
    o.packaging_fee IS NOT NULL
    AND o.packaging_fee <> COALESCE(p.packaging_fee, CAST(pack.config_value AS DECIMAL(10,2)), 50.00)
  );

-- 5. 分别记录运费、包装费是否被改过。必须在 fee_adjusted 之后，空库才不会因缺少列失败
SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'animal_orders'
  AND COLUMN_NAME = 'shipping_adjusted';

SET @sql = IF(@exist = 0,
  'ALTER TABLE animal_orders
     ADD COLUMN shipping_adjusted TINYINT NOT NULL DEFAULT 0 COMMENT ''运费是否被管理员改过：0 否，1 是'' AFTER fee_adjusted',
  'SELECT ''Column shipping_adjusted already exists'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'animal_orders'
  AND COLUMN_NAME = 'packaging_adjusted';

SET @sql = IF(@exist = 0,
  'ALTER TABLE animal_orders
     ADD COLUMN packaging_adjusted TINYINT NOT NULL DEFAULT 0 COMMENT ''包装费是否被管理员改过：0 否，1 是'' AFTER shipping_adjusted',
  'SELECT ''Column packaging_adjusted already exists'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

UPDATE `animal_orders` o
LEFT JOIN `animal_prices` p
  ON p.variety_id = o.variety_id AND p.specification_id = o.specification_id
LEFT JOIN `system_configs` ship
  ON ship.config_key = 'animal_shipping_fee'
LEFT JOIN `system_configs` pack
  ON pack.config_key = 'animal_packaging_fee'
SET
  o.shipping_adjusted = CASE
    WHEN o.shipping_fee IS NOT NULL
      AND o.shipping_fee <> COALESCE(p.shipping_fee, CAST(ship.config_value AS DECIMAL(10,2)), 50.00)
      THEN 1
    WHEN o.shipping_fee IS NULL AND o.fee_adjusted = 1 THEN 1
    ELSE 0
  END,
  o.packaging_adjusted = CASE
    WHEN o.packaging_fee IS NOT NULL
      AND o.packaging_fee <> COALESCE(p.packaging_fee, CAST(pack.config_value AS DECIMAL(10,2)), 50.00)
      THEN 1
    WHEN o.packaging_fee IS NULL AND o.fee_adjusted = 1 THEN 1
    ELSE 0
  END;

UPDATE `animal_orders`
SET fee_adjusted = IF(shipping_adjusted = 1 OR packaging_adjusted = 1, 1, 0);

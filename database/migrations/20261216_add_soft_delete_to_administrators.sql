/**
 * 管理员改为软删除
 * 日期: 2026-12-16
 *
 * 背景：
 *   administrators 是审计主体，users / equipment_reservations / cage_reservations /
 *   experiment_operations / animal_orders / reagent_orders 六张表都通过 audit_by 指向它。
 *   物理删除会触发外键约束失败（未声明 ON DELETE，MySQL 默认 RESTRICT）：
 *     Cannot delete or update a parent row: a foreign key constraint fails
 *     (`ailimo`.`animal_orders`, CONSTRAINT `animal_orders_ibfk_11` ...)
 *   而把 audit_by 置 NULL 又等于抹掉"这一单是谁审的"，审计上不可接受。
 *
 * 方案：
 *   增加 deleted_at 列，删除动作只写这个时间戳，行本身保留：
 *     - 历史订单的审核人仍能 join 出用户名
 *     - 列表 / 登录 / 权限校验自动排除已删除账号
 *
 * 说明：username 的唯一索引保留不动。已删除的账号仍占用用户名，
 *       因此不提供同名复用；新建同名账号会得到明确提示，
 *       避免后来的同名人"继承"前任的审核记录。
 */

SELECT COUNT(*) INTO @exist FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'administrators'
  AND COLUMN_NAME = 'deleted_at';

SET @sql = IF(@exist = 0,
  'ALTER TABLE administrators ADD COLUMN deleted_at DATETIME NULL DEFAULT NULL COMMENT ''删除时间，NULL 表示未删除'' AFTER last_login_ip',
  'SELECT ''Column deleted_at already exists in administrators'' AS message'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

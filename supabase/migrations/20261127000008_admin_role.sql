-- 新角色：管理员（单独一个文件，新的枚举值要先提交才能在别处使用）
alter type public.user_role add value if not exists 'admin';

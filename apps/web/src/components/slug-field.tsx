import { Form, Input, Space, type FormRule } from 'antd';
import type { ReactNode } from 'react';

/** Campo «Enlace» del negocio, con el dominio (`waver.paoloperini.dev/`) pegado al input. */
export function SlugField({ rule, extra }: { rule: FormRule; extra: ReactNode }) {
  return (
    <Form.Item label="Enlace" htmlFor="slug" extra={extra}>
      <Space.Compact block>
        <Space.Addon>{window.location.host}/</Space.Addon>
        <Form.Item name="slug" noStyle rules={[rule]}>
          <Input id="slug" maxLength={40} />
        </Form.Item>
      </Space.Compact>
    </Form.Item>
  );
}

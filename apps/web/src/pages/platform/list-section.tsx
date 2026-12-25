import type { InfiniteData, UseInfiniteQueryResult } from '@tanstack/react-query';
import { Flex, Input, Table, type TableColumnsType } from 'antd';
import type { ReactNode } from 'react';
import { Handoff, ProgressButton, TableSkeleton } from '../../craft/index.tsx';
import { PlatformError } from './platform-common.tsx';

interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

/** Lista del panel: búsqueda (o filtros propios), tabla y «Cargar más» (paginación por cursor). */
export function ListSection<T extends { id: string }>({
  list,
  columns,
  placeholder = 'Buscar',
  onSearch,
  toolbar,
}: {
  list: UseInfiniteQueryResult<InfiniteData<Page<T>>>;
  columns: TableColumnsType<T>;
  placeholder?: string;
  onSearch?: (query: string) => void;
  toolbar?: ReactNode;
}) {
  const rows = list.data?.pages.flatMap((page) => page.data) ?? [];
  return (
    <Flex vertical gap="middle">
      {toolbar}
      {onSearch && (
        <Input.Search
          placeholder={placeholder}
          aria-label={placeholder}
          allowClear
          maxLength={100}
          onSearch={(value) => onSearch(value.trim())}
          style={{ maxWidth: 360 }}
        />
      )}
      {list.isError ? (
        <PlatformError error={list.error} />
      ) : (
        <Handoff loading={list.isPending} skeleton={<TableSkeleton rows={6} />}>
          <Table<T>
            rowKey="id"
            size="small"
            dataSource={rows}
            columns={columns}
            pagination={false}
            scroll={{ x: true }}
          />
        </Handoff>
      )}
      {list.hasNextPage && (
        <ProgressButton
          onClick={() => void list.fetchNextPage()}
          busy={list.isFetchingNextPage}
          style={{ alignSelf: 'center' }}
        >
          Cargar más
        </ProgressButton>
      )}
    </Flex>
  );
}
